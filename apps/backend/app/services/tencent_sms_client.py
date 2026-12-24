"""腾讯云短信 API 3.0（TC3-HMAC-SHA256）纯异步协议客户端，不触碰数据库与业务状态。"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
from dataclasses import dataclass
from datetime import UTC, datetime

import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.core.config import Settings
from app.core.error_codes import ErrorCode
from app.core.exceptions import AppException

TENCENT_SMS_HOST = "sms.tencentcloudapi.com"
TENCENT_SMS_ENDPOINT = f"https://{TENCENT_SMS_HOST}"
TENCENT_SMS_SERVICE = "sms"
TENCENT_SMS_ACTION = "SendSms"
TENCENT_SMS_VERSION = "2021-01-11"
TENCENT_SMS_CONTENT_TYPE = "application/json; charset=utf-8"

_RETRYABLE_TOP_ERROR_PREFIXES = (
    "RequestLimitExceeded",
    "InternalError",
    "ServiceUnavailable",
    "LimitExceeded.AppId",
)

_SEND_STATUS_SUMMARY_MAP: dict[str, str] = {
    "FailedOperation.InsufficientBalanceInSmsPackage": "腾讯云短信套餐包余量不足，请及时续费后恢复任务",
    "FailedOperation.SignatureIncorrectOrUnapproved": "腾讯云短信签名未审批通过或名称不匹配",
    "FailedOperation.TemplateIncorrectOrUnapproved": "腾讯云短信模板未审批通过或模板 ID 不匹配",
    "InvalidParameterValue.IncorrectPhoneNumber": "接收短信的手机号格式不被腾讯云认可",
    "LimitExceeded.PhoneNumberThirtySecondLimit": "目标手机号触发腾讯云 30 秒发送频控",
    "LimitExceeded.PhoneNumberOneHourLimit": "目标手机号触发腾讯云 1 小时发送频控",
    "LimitExceeded.PhoneNumberDailyLimit": "目标手机号触发腾讯云当日发送频控",
}


class TencentSmsRetryableError(AppException):
    """明确可安全重试的短信传输或服务端临时故障。"""

    def __init__(self, message: str = "腾讯云短信通道暂时不可用，等待重试") -> None:
        super().__init__(status_code=503, code=ErrorCode.SERVICE_UNAVAILABLE, message=message)


class TencentSmsUnknownError(Exception):
    """短信请求可能已送达但响应超时或中断，禁止自动盲目重发。"""

    def __init__(self, summary: str = "腾讯云短信发送响应超时，结果未知，已暂停自动重发避免重复通知") -> None:
        super().__init__(summary)
        self.error_code = "SMS_DELIVERY_UNKNOWN"
        self.summary = summary


class TencentSmsRejectedError(Exception):
    """腾讯云或协议校验明确拒绝发送，需人工核查配置、余额或号码后恢复。"""

    def __init__(self, error_code: str, summary: str) -> None:
        super().__init__(summary)
        self.error_code = error_code[:64]
        self.summary = summary[:500]


@dataclass(frozen=True, slots=True)
class SmsSendReceipt:
    """单条短信发送成功后的腾讯云回执摘要。"""

    request_id: str
    serial_no: str
    fee: int


class _ApiError(BaseModel):
    model_config = ConfigDict(extra="ignore")

    code: str = Field(alias="Code", min_length=1)
    message: str = Field(alias="Message", default="")


class _SendStatusItem(BaseModel):
    model_config = ConfigDict(extra="ignore")

    serial_no: str = Field(alias="SerialNo", default="")
    phone_number: str = Field(alias="PhoneNumber", default="")
    fee: int = Field(alias="Fee", default=0)
    code: str = Field(alias="Code", min_length=1)
    message: str = Field(alias="Message", default="")


class _SendSmsResponseBody(BaseModel):
    model_config = ConfigDict(extra="ignore")

    request_id: str = Field(alias="RequestId", min_length=1)
    error: _ApiError | None = Field(alias="Error", default=None)
    send_status_set: list[_SendStatusItem] | None = Field(alias="SendStatusSet", default=None)


class _SendSmsEnvelope(BaseModel):
    model_config = ConfigDict(extra="ignore")

    response: _SendSmsResponseBody = Field(alias="Response")


def _hmac_sha256(key: bytes, message: str) -> bytes:
    return hmac.new(key, message.encode("utf-8"), hashlib.sha256).digest()


def build_tc3_authorization(
    *,
    secret_id: str,
    secret_key: str,
    payload_bytes: bytes,
    timestamp: int,
    service: str = TENCENT_SMS_SERVICE,
    host: str = TENCENT_SMS_HOST,
    action: str = TENCENT_SMS_ACTION,
    content_type: str = TENCENT_SMS_CONTENT_TYPE,
) -> str:
    """按腾讯云 API 3.0 官方规范生成 TC3-HMAC-SHA256 Authorization 头。"""
    algorithm = "TC3-HMAC-SHA256"
    canonical_uri = "/"
    canonical_querystring = ""
    signed_headers = "content-type;host;x-tc-action"
    canonical_headers = f"content-type:{content_type}\nhost:{host}\nx-tc-action:{action.lower()}\n"
    hashed_payload = hashlib.sha256(payload_bytes).hexdigest()
    canonical_request = (
        f"POST\n{canonical_uri}\n{canonical_querystring}\n{canonical_headers}\n{signed_headers}\n{hashed_payload}"
    )
    utc_date = datetime.fromtimestamp(timestamp, tz=UTC).strftime("%Y-%m-%d")
    credential_scope = f"{utc_date}/{service}/tc3_request"
    hashed_canonical = hashlib.sha256(canonical_request.encode("utf-8")).hexdigest()
    string_to_sign = f"{algorithm}\n{timestamp}\n{credential_scope}\n{hashed_canonical}"
    secret_date = _hmac_sha256(f"TC3{secret_key}".encode("utf-8"), utc_date)
    secret_service = _hmac_sha256(secret_date, service)
    secret_signing = _hmac_sha256(secret_service, "tc3_request")
    signature = hmac.new(secret_signing, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()
    return (
        f"{algorithm} Credential={secret_id}/{credential_scope}, SignedHeaders={signed_headers}, Signature={signature}"
    )


def _sanitize_provider_code(raw_code: str) -> str:
    """归一化第三方错误码为白名单安全标识，避免非预期字符写入任务摘要。"""
    cleaned = "".join(ch for ch in raw_code if ch.isascii() and (ch.isalnum() or ch in {".", "_", "-"}))
    if not cleaned:
        return "SMS_PROVIDER_REJECTED"
    return f"SMS_{cleaned}"[:64]


class TencentSmsClient:
    """腾讯云短信 API 3.0 异步客户端，由调用方负责管理共享 httpx.AsyncClient 生命周期。"""

    def __init__(self, settings: Settings, http: httpx.AsyncClient) -> None:
        settings.validate_tencent_sms()
        if not settings.tencent_sms_enabled:
            raise ValueError("TencentSmsClient requires TENCENT_SMS_ENABLED=true")
        self._secret_id = settings.tencent_sms_secret_id.strip()
        self._secret_key = settings.tencent_sms_secret_key.strip()
        self._sdk_app_id = settings.tencent_sms_sdk_app_id.strip()
        self._sign_name = settings.tencent_sms_sign_name.strip()
        self._region = settings.tencent_sms_region.strip()
        self._http = http

    async def send_sms(
        self,
        *,
        phone_e164: str,
        template_id: str,
        template_params: list[str] | None = None,
    ) -> SmsSendReceipt:
        """向单个 E.164 手机号发送指定模板短信，严格区分可重试、不可重试与结果未知。"""
        body: dict[str, object] = {
            "PhoneNumberSet": [phone_e164],
            "SmsSdkAppId": self._sdk_app_id,
            "SignName": self._sign_name,
            "TemplateId": template_id,
        }
        if template_params:
            body["TemplateParamSet"] = template_params
        payload_bytes = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        timestamp = int(datetime.now(UTC).timestamp())
        headers = {
            "Authorization": build_tc3_authorization(
                secret_id=self._secret_id,
                secret_key=self._secret_key,
                payload_bytes=payload_bytes,
                timestamp=timestamp,
            ),
            "Content-Type": TENCENT_SMS_CONTENT_TYPE,
            "Host": TENCENT_SMS_HOST,
            "X-TC-Action": TENCENT_SMS_ACTION,
            "X-TC-Version": TENCENT_SMS_VERSION,
            "X-TC-Timestamp": str(timestamp),
            "X-TC-Region": self._region,
        }
        try:
            async with asyncio.timeout(10):
                response = await self._http.post(TENCENT_SMS_ENDPOINT, content=payload_bytes, headers=headers)
        except (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout) as exc:
            raise TencentSmsRetryableError("腾讯云短信连接失败，稍后自动重试") from exc
        except (httpx.ReadTimeout, httpx.WriteTimeout, httpx.RemoteProtocolError, httpx.ReadError, TimeoutError) as exc:
            raise TencentSmsUnknownError() from exc
        except httpx.HTTPError as exc:
            raise TencentSmsUnknownError("腾讯云短信网络传输中断，结果未知，已暂停自动重发") from exc

        if response.status_code == 429 or response.status_code >= 500:
            raise TencentSmsRetryableError(f"腾讯云短信服务暂时返回 HTTP {response.status_code}，稍后重试")
        if response.status_code != 200:
            raise TencentSmsRejectedError(
                f"SMS_HTTP_{response.status_code}",
                f"腾讯云短信接口拒绝请求（HTTP {response.status_code}），请核对配置",
            )

        try:
            envelope = _SendSmsEnvelope.model_validate(response.json())
        except (ValueError, ValidationError) as exc:
            raise TencentSmsUnknownError("腾讯云短信响应结构无法解析，结果未知，已暂停自动重发") from exc

        result = envelope.response
        if result.error is not None:
            if result.error.code.startswith(_RETRYABLE_TOP_ERROR_PREFIXES):
                raise TencentSmsRetryableError(f"腾讯云短信临时限流或内部繁忙（{result.error.code}），稍后重试")
            raise TencentSmsRejectedError(
                _sanitize_provider_code(result.error.code),
                f"腾讯云短信接口返回错误（{result.error.code}），请核对 CAM 密钥、权限或应用配置",
            )

        if not result.send_status_set:
            raise TencentSmsUnknownError("腾讯云短信响应缺少发送状态明细，结果未知，已暂停自动重发")

        item = result.send_status_set[0]
        if item.code != "Ok":
            summary = _SEND_STATUS_SUMMARY_MAP.get(
                item.code,
                f"腾讯云短信发送被拒（{item.code}），请核对模板、签名、套餐余量或目标手机号",
            )
            raise TencentSmsRejectedError(_sanitize_provider_code(item.code), summary)

        return SmsSendReceipt(request_id=result.request_id, serial_no=item.serial_no, fee=item.fee)


__all__ = [
    "SmsSendReceipt",
    "TENCENT_SMS_ACTION",
    "TENCENT_SMS_CONTENT_TYPE",
    "TENCENT_SMS_ENDPOINT",
    "TENCENT_SMS_HOST",
    "TENCENT_SMS_SERVICE",
    "TENCENT_SMS_VERSION",
    "TencentSmsClient",
    "TencentSmsRejectedError",
    "TencentSmsRetryableError",
    "TencentSmsUnknownError",
    "build_tc3_authorization",
]
