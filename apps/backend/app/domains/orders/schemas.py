from datetime import datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class CheckoutLine(BaseModel):
    model_config = ConfigDict(extra="forbid")

    sku_id: UUID
    quantity: int = Field(ge=1, le=999)


class CheckoutRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    request_id: UUID
    items: list[CheckoutLine] = Field(min_length=1, max_length=50)
    fulfillment_mode: Literal["local", "home_delivery"] = Field(
        default="local", description="订单履约方式：到店核销（local）或送货上门（home_delivery）"
    )
    address_id: UUID | None = None
    points_to_use: int = Field(
        default=0, ge=0, le=9999999999999, description="本次使用整数积分，受账户余额及逐件SKU上限约束"
    )
    quote_fingerprint: str | None = Field(default=None, min_length=64, max_length=64)


class OrderAcceptance(BaseModel):
    model_config = ConfigDict(extra="forbid")

    revision: int = Field(gt=0)


class QuoteLine(BaseModel):
    model_config = ConfigDict(frozen=True)

    sku_id: UUID
    product_id: UUID
    product_name: str
    sku_code: str
    specifications: dict[str, str]
    quantity: int
    unit_price: Decimal
    line_amount: Decimal
    points_deduction: int = 0
    max_points_deduction: int = 0
    product_revision: int
    product_type: str
    price_snapshot: dict[str, object]
    category_snapshot: dict[str, object]
    brand_snapshot: dict[str, object] | None
    commission_snapshot: dict[str, object]
    purchase_limit_quantity: int
    weight_grams: int | None


class CheckoutQuote(BaseModel):
    model_config = ConfigDict(frozen=True)

    items: list[QuoteLine]
    shipping_snapshot: dict[str, object]
    product_type: str
    items_amount: Decimal
    freight_amount: Decimal
    total_amount: Decimal
    order_gross_amount: Decimal
    points_deduction: int
    available_points: str
    maximum_points: int
    merchant_id: UUID
    merchant_snapshot: dict[str, object]
    fulfillment_mode: str
    home_delivery_min_amount: Decimal = Field(
        default=Decimal("0.00"), description="后台配置的送货上门最低起送金额（按积分抵扣前商品总额判断）"
    )
    home_delivery_eligible: bool = Field(default=False, description="当前订单是否达到送货上门起送门槛")
    home_delivery_shortfall: Decimal = Field(default=Decimal("0.00"), description="距离送货上门起送门槛还差的金额")
    address_id: UUID | None
    address_snapshot: dict[str, object] | None
    buyer_level_id: UUID | None
    buyer_level_snapshot: dict[str, object]
    fingerprint: str
    expires_at: datetime


class OrderItemRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    sku_id: UUID
    product_name: str
    sku_code: str
    specifications: dict[str, str]
    quantity: int
    unit_price: Decimal
    line_amount: Decimal
    points_deduction: int
    price_snapshot: dict[str, object]


class OrderRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    status: str
    product_type: str
    items_amount: Decimal
    freight_amount: Decimal
    total_amount: Decimal
    order_gross_amount: Decimal
    points_deduction: int
    merchant_id: UUID | None
    merchant_snapshot: dict[str, object] | None
    fulfillment_mode: str
    address_snapshot: dict[str, object] | None
    shipping_snapshot: dict[str, object]
    buyer_level_snapshot: dict[str, object]
    settlement_kind: str | None
    expires_at: datetime
    created_at: datetime
    revision: int
    acceptance_status: str
    redemption_method: Literal["code_scan", "photo_delivery", "merchant_confirm", "admin_confirm"] | None = Field(
        default=None, description="已核销订单的核销方式：扫码核销、拍照送达核销、商家确认送达或管理员确认完成"
    )
    delivery_proof_url: str | None = Field(default=None, description="送货上门拍照核销的送达照片公开访问路径")
    delivery_proof_thumb_url: str | None = Field(default=None, description="送货上门拍照核销的送达照片缩略图路径")
    items: list[OrderItemRead]


class OrderFact(BaseModel):
    model_config = ConfigDict(from_attributes=True, frozen=True)

    id: UUID
    user_id: UUID
    status: str
    product_type: str
    currency: str
    items_amount: Decimal
    freight_amount: Decimal
    total_amount: Decimal
    order_gross_amount: Decimal
    points_deduction: int
    merchant_id: UUID | None
    fulfillment_mode: str
    expires_at: datetime
    created_at: datetime
    paid_at: datetime | None
    accepted_payment_attempt_id: UUID | None
    settlement_kind: str | None
    acceptance_status: str


class OrderItemFact(OrderItemRead):
    model_config = ConfigDict(from_attributes=True, frozen=True)

    order_id: UUID
    product_id: UUID


class AdminOrderSummary(OrderFact):
    """管理端订单发现入口，不包含收货地址与订单明细。"""

    revision: int = Field(default=1, ge=1, description="订单乐观锁版本")
    merchant_name: str | None = Field(default=None, description="所属商家名称")
    fulfillment_status: str | None = Field(default=None, description="当前履约状态")
    redemption_method: Literal["code_scan", "photo_delivery", "merchant_confirm", "admin_confirm"] | None = Field(
        default=None, description="已核销订单的核销方式"
    )


class OperationIntentRead(BaseModel):
    request_id: UUID
