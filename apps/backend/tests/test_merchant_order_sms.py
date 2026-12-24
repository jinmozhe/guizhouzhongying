"""商家订单短信通知编排与持久任务校验离线测试源码（仅在明确授权 pytest 时执行）。"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any
from uuid import UUID

import pytest

from app.core.config import Settings
from app.core.exceptions import AppException
from app.core.identifiers import new_uuid7
from app.domains.durable_tasks import DurableTaskService, TaskAttentionRequired
from app.services.merchant_order_sms import (
    MERCHANT_ORDER_SMS_TASK_TYPE,
    MerchantOrderSmsService,
    enqueue_merchant_order_sms_in_open_transaction,
    resolve_order_notify_merchant_ids,
)
from app.services.tencent_sms_client import (
    SmsSendReceipt,
    TencentSmsRejectedError,
    TencentSmsRetryableError,
    TencentSmsUnknownError,
)


class _ScalarResult:
    def __init__(self, items: list[Any]) -> None:
        self._items = items

    def __iter__(self):
        return iter(self._items)

    def one_or_none(self) -> Any:
        return self._items[0] if self._items else None


class _FakeAsyncSession:
    """最小内存会话替身，用于离线验证商家去重、入队与投递前状态核验。"""

    def __init__(self, scalar_batches: list[list[Any]]) -> None:
        self._scalar_batches = list(scalar_batches)
        self.added: list[Any] = []
        self._in_tx = False

    def in_transaction(self) -> bool:
        return self._in_tx

    def begin(self) -> "_FakeAsyncSession":
        return self

    async def __aenter__(self) -> "_FakeAsyncSession":
        self._in_tx = True
        return self

    async def __aexit__(self, exc_type: object, exc: object, tb: object) -> None:
        self._in_tx = False

    async def scalars(self, _statement: Any) -> _ScalarResult:
        return _ScalarResult(self._scalar_batches.pop(0) if self._scalar_batches else [])

    def add(self, obj: Any) -> None:
        self.added.append(obj)

    async def flush(self) -> None:
        return None


class _StubSmsClient:
    def __init__(self, outcome: SmsSendReceipt | Exception) -> None:
        self._outcome = outcome
        self.calls: list[tuple[str, str]] = []

    async def send_sms(
        self,
        *,
        phone_e164: str,
        template_id: str,
        template_params: list[str] | None = None,
    ) -> SmsSendReceipt:
        del template_params
        self.calls.append((phone_e164, template_id))
        if isinstance(self._outcome, Exception):
            raise self._outcome
        return self._outcome


def _sms_settings(*, enabled: bool = True, local_template: str = "") -> Settings:
    return Settings(
        _env_file=None,
        TENCENT_SMS_ENABLED=enabled,
        TENCENT_SMS_SECRET_ID="unit-sms-id-sample",
        TENCENT_SMS_SECRET_KEY="unit-sms-key-sample",
        TENCENT_SMS_SDK_APP_ID="1401243048",
        TENCENT_SMS_SIGN_NAME="贵州众赢运营",
        TENCENT_SMS_TEMPLATE_ID_HOME_DELIVERY="2808817",
        TENCENT_SMS_TEMPLATE_ID_LOCAL=local_template,
        TENCENT_SMS_REGION="ap-guangzhou",
    )


def test_durable_task_validate_input_accepts_merchant_order_sms_pair() -> None:
    order_id = str(new_uuid7())
    merchant_id = str(new_uuid7())
    DurableTaskService._validate_input(
        MERCHANT_ORDER_SMS_TASK_TYPE,
        f"merchant-order-sms:{order_id}:{merchant_id}",
        {"schema_version": 1, "order_id": order_id, "merchant_id": merchant_id},
        3,
    )
    with pytest.raises(AppException):
        DurableTaskService._validate_input(
            MERCHANT_ORDER_SMS_TASK_TYPE,
            f"merchant-order-sms:{order_id}",
            {"schema_version": 1, "order_id": order_id},
            3,
        )


@pytest.mark.asyncio
async def test_resolve_and_enqueue_deduplicates_single_and_multiple_merchants() -> None:
    order_id = new_uuid7()
    merchant_a = new_uuid7()
    merchant_b = new_uuid7()

    # 单商家多商品订单：去重后仅生成 1 条任务
    single_order = SimpleNamespace(id=order_id, merchant_id=merchant_a, fulfillment_mode="home_delivery")
    session_single = _FakeAsyncSession(scalar_batches=[[merchant_a, merchant_a], []])
    count_single = await enqueue_merchant_order_sms_in_open_transaction(
        session_single,  # type: ignore[arg-type]
        single_order,  # type: ignore[arg-type]
        _sms_settings(),
    )
    assert count_single == 1
    assert len(session_single.added) == 1
    assert session_single.added[0].task_type == MERCHANT_ORDER_SMS_TASK_TYPE
    assert session_single.added[0].business_key == f"merchant-order-sms:{order_id}:{merchant_a}"

    # 未来多商家混单：按去重后的商家逐一入队独立任务
    multi_order = SimpleNamespace(id=order_id, merchant_id=None, fulfillment_mode="home_delivery")
    session_multi = _FakeAsyncSession(scalar_batches=[[merchant_b, merchant_a, merchant_b], [], []])
    resolved = await resolve_order_notify_merchant_ids(
        _FakeAsyncSession(scalar_batches=[[merchant_b, merchant_a, merchant_b]]),  # type: ignore[arg-type]
        multi_order,  # type: ignore[arg-type]
    )
    assert resolved == sorted([merchant_a, merchant_b], key=lambda item: item.hex)
    count_multi = await enqueue_merchant_order_sms_in_open_transaction(
        session_multi,  # type: ignore[arg-type]
        multi_order,  # type: ignore[arg-type]
        _sms_settings(),
    )
    assert count_multi == 2
    assert len(session_multi.added) == 2

    # 到店核销未配置模板且或开关关闭时不入队
    local_order = SimpleNamespace(id=order_id, merchant_id=merchant_a, fulfillment_mode="local")
    session_local = _FakeAsyncSession(scalar_batches=[])
    assert (
        await enqueue_merchant_order_sms_in_open_transaction(
            session_local,  # type: ignore[arg-type]
            local_order,  # type: ignore[arg-type]
            _sms_settings(),
        )
        == 0
    )
    assert (
        await enqueue_merchant_order_sms_in_open_transaction(
            session_local,  # type: ignore[arg-type]
            single_order,  # type: ignore[arg-type]
            _sms_settings(enabled=False),
        )
        == 0
    )


@pytest.mark.asyncio
async def test_deliver_handles_success_skips_and_error_routing() -> None:
    order_id: UUID = new_uuid7()
    merchant_id: UUID = new_uuid7()
    paid_order = SimpleNamespace(id=order_id, status="paid", fulfillment_mode="home_delivery")
    available_voucher = SimpleNamespace(status="available")
    valid_merchant = SimpleNamespace(id=merchant_id, phone_e164="+8613800138000")

    # 正常送达
    client_ok = _StubSmsClient(SmsSendReceipt(request_id="req-ok", serial_no="ser-ok", fee=1))
    session_ok = _FakeAsyncSession(scalar_batches=[[paid_order], [available_voucher], [valid_merchant]])
    await MerchantOrderSmsService(session_ok, _sms_settings(), client_ok).deliver(order_id, merchant_id)  # type: ignore[arg-type]
    assert client_ok.calls == [("+8613800138000", "2808817")]

    # 凭证已退款时自动跳过不发短信
    client_skip = _StubSmsClient(SmsSendReceipt(request_id="req-skip", serial_no="ser-skip", fee=1))
    refunded_voucher = SimpleNamespace(status="refunded")
    session_skip = _FakeAsyncSession(scalar_batches=[[paid_order], [refunded_voucher]])
    await MerchantOrderSmsService(session_skip, _sms_settings(), client_skip).deliver(order_id, merchant_id)  # type: ignore[arg-type]
    assert client_skip.calls == []

    # 非法手机号直转人工关注
    invalid_merchant = SimpleNamespace(id=merchant_id, phone_e164="0851-88888888")
    session_invalid = _FakeAsyncSession(scalar_batches=[[paid_order], [available_voucher], [invalid_merchant]])
    with pytest.raises(TaskAttentionRequired) as invalid_exc:
        await MerchantOrderSmsService(session_invalid, _sms_settings(), client_ok).deliver(order_id, merchant_id)  # type: ignore[arg-type]
    assert invalid_exc.value.error_code == "SMS_PHONE_INVALID"

    # 结果未知与业务拒绝直转人工关注，连接异常继续走重试
    for err, expected_cls in (
        (TencentSmsUnknownError(), TaskAttentionRequired),
        (TencentSmsRejectedError("SMS_REJECTED", "被拒绝"), TaskAttentionRequired),
        (TencentSmsRetryableError("连接失败"), TencentSmsRetryableError),
    ):
        session_err = _FakeAsyncSession(scalar_batches=[[paid_order], [available_voucher], [valid_merchant]])
        client_err = _StubSmsClient(err)
        with pytest.raises(expected_cls):
            await MerchantOrderSmsService(session_err, _sms_settings(), client_err).deliver(order_id, merchant_id)  # type: ignore[arg-type]
