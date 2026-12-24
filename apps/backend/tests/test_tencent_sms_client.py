"""腾讯云短信 API 3.0 协议客户端离线回归测试源码（仅在明确授权 pytest 时执行）。"""

from __future__ import annotations

import hashlib
import hmac
import json
from datetime import UTC, datetime

import httpx
import pytest

from app.core.config import Settings
from app.services.tencent_sms_client import (
    TENCENT_SMS_ACTION,
    TENCENT_SMS_CONTENT_TYPE,
    TENCENT_SMS_HOST,
    TENCENT_SMS_SERVICE,
    TENCENT_SMS_VERSION,
    TencentSmsClient,
    TencentSmsRejectedError,
    TencentSmsRetryableError,
    TencentSmsUnknownError,
    build_tc3_authorization,
)


def _make_sms_settings(**overrides: object) -> Settings:
    defaults: dict[str, object] = {
        "TENCENT_SMS_ENABLED": True,
        "TENCENT_SMS_SECRET_ID": "unit-sms-id-sample",
        "TENCENT_SMS_SECRET_KEY": "unit-sms-key-sample",
        "TENCENT_SMS_SDK_APP_ID": "1401243048",
        "TENCENT_SMS_SIGN_NAME": "贵州众赢运营",
        "TENCENT_SMS_TEMPLATE_ID_HOME_DELIVERY": "2808817",
        "TENCENT_SMS_TEMPLATE_ID_LOCAL": "",
        "TENCENT_SMS_REGION": "ap-guangzhou",
    }
    defaults.update(overrides)
    return Settings(_env_file=None, **defaults)  # type: ignore[arg-type]


def test_settings_validate_tencent_sms_disabled_passes() -> None:
    settings = Settings(_env_file=None, TENCENT_SMS_ENABLED=False)
    settings.validate_tencent_sms()
    assert settings.tencent_sms_template_for("home_delivery") is None
    assert settings.tencent_sms_template_for("local") is None


def test_settings_validate_tencent_sms_rejects_invalid_values() -> None:
    with pytest.raises(ValueError, match="TENCENT_SMS_SECRET_ID"):
        _make_sms_settings(TENCENT_SMS_SECRET_ID="placeholder_id").validate_tencent_sms()
    with pytest.raises(ValueError, match="TENCENT_SMS_SECRET_KEY"):
        _make_sms_settings(TENCENT_SMS_SECRET_KEY="").validate_tencent_sms()
    with pytest.raises(ValueError, match="TENCENT_SMS_SDK_APP_ID"):
        _make_sms_settings(TENCENT_SMS_SDK_APP_ID="app-abc").validate_tencent_sms()
    with pytest.raises(ValueError, match="template id"):
        _make_sms_settings(
            TENCENT_SMS_TEMPLATE_ID_HOME_DELIVERY="", TENCENT_SMS_TEMPLATE_ID_LOCAL=""
        ).validate_tencent_sms()
    with pytest.raises(ValueError, match="TENCENT_SMS_REGION"):
        _make_sms_settings(TENCENT_SMS_REGION="INVALID_REGION").validate_tencent_sms()


def test_settings_template_resolution_by_fulfillment_mode() -> None:
    settings = _make_sms_settings()
    settings.validate_tencent_sms()
    assert settings.tencent_sms_template_for("home_delivery") == "2808817"
    assert settings.tencent_sms_template_for("local") is None
    assert settings.tencent_sms_template_for("legacy") is None


def test_tc3_authorization_matches_reference_algorithm() -> None:
    payload = b'{"PhoneNumberSet":["+8613800138000"],"SmsSdkAppId":"1401243048","SignName":"\\u8d35\\u5dde","TemplateId":"2808817"}'
    timestamp = 1766544000
    secret_id = "unit-sms-id"
    secret_key = "unit-sms-key"
    actual = build_tc3_authorization(
        secret_id=secret_id,
        secret_key=secret_key,
        payload_bytes=payload,
        timestamp=timestamp,
    )
    utc_date = datetime.fromtimestamp(timestamp, tz=UTC).strftime("%Y-%m-%d")
    canonical_headers = (
        f"content-type:{TENCENT_SMS_CONTENT_TYPE}\nhost:{TENCENT_SMS_HOST}\nx-tc-action:{TENCENT_SMS_ACTION.lower()}\n"
    )
    canonical_request = (
        f"POST\n/\n\n{canonical_headers}\ncontent-type;host;x-tc-action\n{hashlib.sha256(payload).hexdigest()}"
    )
    scope = f"{utc_date}/{TENCENT_SMS_SERVICE}/tc3_request"
    string_to_sign = (
        f"TC3-HMAC-SHA256\n{timestamp}\n{scope}\n{hashlib.sha256(canonical_request.encode('utf-8')).hexdigest()}"
    )
    k_date = hmac.new(f"TC3{secret_key}".encode("utf-8"), utc_date.encode("utf-8"), hashlib.sha256).digest()
    k_service = hmac.new(k_date, TENCENT_SMS_SERVICE.encode("utf-8"), hashlib.sha256).digest()
    k_signing = hmac.new(k_service, b"tc3_request", hashlib.sha256).digest()
    expected_sig = hmac.new(k_signing, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()
    expected = (
        f"TC3-HMAC-SHA256 Credential={secret_id}/{scope}, "
        f"SignedHeaders=content-type;host;x-tc-action, Signature={expected_sig}"
    )
    assert actual == expected


@pytest.mark.asyncio
async def test_send_sms_success_and_headers() -> None:
    settings = _make_sms_settings()
    captured: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["headers"] = dict(request.headers)
        captured["body"] = json.loads(request.content.decode("utf-8"))
        return httpx.Response(
            200,
            json={
                "Response": {
                    "RequestId": "req-001",
                    "SendStatusSet": [
                        {
                            "SerialNo": "serial-001",
                            "PhoneNumber": "+8613800138000",
                            "Fee": 1,
                            "Code": "Ok",
                            "Message": "send success",
                        }
                    ],
                }
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        client = TencentSmsClient(settings, http)
        receipt = await client.send_sms(phone_e164="+8613800138000", template_id="2808817")

    assert receipt.request_id == "req-001"
    assert receipt.serial_no == "serial-001"
    assert receipt.fee == 1
    headers = captured["headers"]
    assert isinstance(headers, dict)
    assert headers["x-tc-action"] == TENCENT_SMS_ACTION
    assert headers["x-tc-version"] == TENCENT_SMS_VERSION
    assert headers["x-tc-region"] == "ap-guangzhou"
    assert str(headers["authorization"]).startswith("TC3-HMAC-SHA256 Credential=")
    assert captured["body"] == {
        "PhoneNumberSet": ["+8613800138000"],
        "SmsSdkAppId": "1401243048",
        "SignName": "贵州众赢运营",
        "TemplateId": "2808817",
    }


@pytest.mark.asyncio
async def test_send_sms_classifies_retryable_unknown_and_rejected_errors() -> None:
    settings = _make_sms_settings()

    def connect_fail(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused", request=request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(connect_fail)) as http:
        with pytest.raises(TencentSmsRetryableError):
            await TencentSmsClient(settings, http).send_sms(phone_e164="+8613800138000", template_id="2808817")

    def read_timeout(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("read timed out", request=request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(read_timeout)) as http:
        with pytest.raises(TencentSmsUnknownError) as exc_info:
            await TencentSmsClient(settings, http).send_sms(phone_e164="+8613800138000", template_id="2808817")
        assert exc_info.value.error_code == "SMS_DELIVERY_UNKNOWN"

    def insufficient_balance(_: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "Response": {
                    "RequestId": "req-002",
                    "SendStatusSet": [
                        {
                            "SerialNo": "",
                            "PhoneNumber": "+8613800138000",
                            "Fee": 0,
                            "Code": "FailedOperation.InsufficientBalanceInSmsPackage",
                            "Message": "insufficient balance",
                        }
                    ],
                }
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(insufficient_balance)) as http:
        with pytest.raises(TencentSmsRejectedError) as rejected:
            await TencentSmsClient(settings, http).send_sms(phone_e164="+8613800138000", template_id="2808817")
        assert "InsufficientBalanceInSmsPackage" in rejected.value.error_code
        assert "套餐包余量不足" in rejected.value.summary
