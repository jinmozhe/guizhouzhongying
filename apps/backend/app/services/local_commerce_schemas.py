from datetime import datetime
from decimal import Decimal
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator, model_validator

from app.core.restricted_html import restricted_html


class LocalInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class OperatorInput(LocalInput):
    name: str = Field(min_length=1, max_length=100)
    phone_e164: str = Field(pattern=r"^\+[1-9][0-9]{6,14}$", description="国际格式授权手机号，中国手机号填写 +86")
    is_active: bool = Field(default=True, strict=True)

    @field_validator("phone_e164", mode="before")
    @classmethod
    def normalize_phone(cls, value: object) -> object:
        if isinstance(value, str):
            value = value.strip()
            if len(value) == 11 and value.startswith("1") and value.isascii() and value.isdigit():
                return "+86" + value
        return value


class OperatorUpdate(OperatorInput):
    revision: int = Field(gt=0)


class OperatorRead(OperatorInput):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    user_id: UUID | None
    revision: int


MERCHANT_ALBUM_MAX_COUNT = 20
MERCHANT_ALBUM_MAX_FILE_BYTES = 5 * 1024 * 1024
MERCHANT_ALBUM_MAX_TOTAL_BYTES = 50 * 1024 * 1024


class MerchantAlbumImageRead(BaseModel):
    model_config = ConfigDict(extra="forbid")
    asset_id: UUID = Field(description="图片资产 ID")
    url: str = Field(description="受控公开访问路径")
    thumb_url: str | None = Field(default=None, description="480px 缩略图公开访问路径，历史资产可能为空")
    original_name: str = Field(description="原始文件名")
    file_size: int = Field(gt=0, description="文件大小，字节")
    width: int | None = Field(default=None, gt=0, description="核验后的展示宽度")
    height: int | None = Field(default=None, gt=0, description="核验后的展示高度")
    frame_count: int | None = Field(default=None, gt=0, description="核验后的帧数")


class PublicMerchantAlbumImageRead(BaseModel):
    model_config = ConfigDict(extra="forbid")
    url: str = Field(description="受控公开访问路径")
    thumb_url: str | None = Field(default=None, description="480px 缩略图公开访问路径，历史资产可能为空")
    width: int = Field(gt=0, description="服务端核验的展示宽度")
    height: int = Field(gt=0, description="服务端核验的展示高度")


class MerchantBase(OperatorInput):
    logo_asset_id: UUID | None = None
    description: Annotated[str, AfterValidator(restricted_html)] = Field(default="", max_length=20000)
    address: str = Field(default="", max_length=300)
    latitude: Decimal | None = Field(default=None, ge=-90, le=90, decimal_places=6, description="公开门店纬度，GCJ-02")
    longitude: Decimal | None = Field(
        default=None, ge=-180, le=180, decimal_places=6, description="公开门店经度，GCJ-02"
    )
    business_hours: str = Field(default="", max_length=200)
    public_phone: str = Field(default="", max_length=40)
    sort_order: int | None = Field(default=None, ge=0, le=2147483647)

    @model_validator(mode="after")
    def validate_map_coordinates(self) -> Self:
        supplied = self.model_fields_set & {"latitude", "longitude"}
        if len(supplied) == 1 or (self.latitude is None) != (self.longitude is None):
            raise ValueError("门店纬度和经度需同时填写或清空")
        return self


class MerchantInput(MerchantBase):
    album_image_asset_ids: list[UUID] = Field(
        default_factory=list,
        max_length=MERCHANT_ALBUM_MAX_COUNT,
        description="有序商家相册图片资产 ID，最多 20 张",
    )

    @field_validator("album_image_asset_ids")
    @classmethod
    def unique_album_images(cls, values: list[UUID]) -> list[UUID]:
        if len(values) != len(set(values)):
            raise ValueError("商家相册图片不能重复")
        return values


class MerchantUpdate(MerchantBase):
    revision: int = Field(gt=0)
    album_image_asset_ids: list[UUID] | None = Field(
        default=None,
        max_length=MERCHANT_ALBUM_MAX_COUNT,
        description="完整有序商家相册图片资产 ID；省略时保留原相册，空数组解除全部关联",
    )

    @field_validator("album_image_asset_ids")
    @classmethod
    def unique_album_images(cls, values: list[UUID] | None) -> list[UUID] | None:
        if values is not None and len(values) != len(set(values)):
            raise ValueError("商家相册图片不能重复")
        return values

    @model_validator(mode="after")
    def reject_null_album_images(self) -> Self:
        if "album_image_asset_ids" in self.model_fields_set and self.album_image_asset_ids is None:
            raise ValueError("商家相册图片列表不能为 null，清空请传空数组")
        return self


class MerchantRead(MerchantBase):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    user_id: UUID | None
    revision: int
    logo_url: str | None = None
    album_image_count: int = Field(default=0, ge=0, description="已绑定的商家相册图片数量")


class MerchantDetailRead(MerchantRead):
    album_images: list[MerchantAlbumImageRead] = Field(default_factory=list, description="有序商家相册图片明细")


class PublicMerchantRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    name: str
    logo_url: str | None = None
    description: str
    description_format: Literal["restricted_html_v1"] = "restricted_html_v1"
    address: str
    latitude: float | None = Field(default=None, description="公开门店纬度，GCJ-02")
    longitude: float | None = Field(default=None, description="公开门店经度，GCJ-02")
    business_hours: str
    public_phone: str
    is_active: bool


class PublicMerchantDetailRead(PublicMerchantRead):
    album_images: list[PublicMerchantAlbumImageRead] = Field(
        default_factory=list, description="公开有序商家相册图片列表"
    )


class BusinessRoleSummaryRead(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID = Field(description="商家或物业授权唯一标识")
    name: str = Field(description="商家或物业名称")
    is_active: bool = Field(description="当前业务授权是否启用")


class LocalRolesRead(BaseModel):
    member: bool = True
    merchant_id: UUID | None
    property_operator_id: UUID | None
    merchant_role: BusinessRoleSummaryRead | None = Field(default=None, description="当前关联的商家核销身份摘要")
    property_role: BusinessRoleSummaryRead | None = Field(default=None, description="当前关联的物业发分身份摘要")


class PhoneLookup(LocalInput):
    phone_e164: str = Field(pattern=r"^\+[1-9][0-9]{6,14}$")

    @field_validator("phone_e164", mode="before")
    @classmethod
    def normalize_phone(cls, value: object) -> object:
        return OperatorInput.normalize_phone(value)


class PropertyTargetRead(BaseModel):
    id: UUID
    display_name: str | None
    phone_masked: str
    phone_verified_at: datetime
    available_points: int | None = Field(
        default=None, ge=0, description="目标会员当前可用积分；历史用户尚未初始化积分账户时为空"
    )


class PropertyGrantCreate(PhoneLookup):
    request_id: UUID
    user_id: UUID
    phone_verified_at: datetime
    points: str = Field(pattern=r"^[1-9][0-9]{0,18}$", description="正整数积分字符串，避免客户端大整数丢失")
    note: str = Field(default="", max_length=200)

    @field_validator("points")
    @classmethod
    def points_range(cls, value: str) -> str:
        if int(value) > 9223372036854775807:
            raise ValueError("积分超过数据库整数存储范围")
        return value


class PropertyGrantRead(BaseModel):
    id: UUID
    request_id: UUID
    user_id: UUID
    points: str
    note: str
    ledger_id: UUID
    created_at: datetime
    target_display_name: str | None = Field(default=None, description="受赠会员展示名称")
    target_phone_masked: str | None = Field(default=None, description="受赠会员脱敏手机号")


class PropertyOverviewRead(BaseModel):
    model_config = ConfigDict(extra="forbid")

    operator_id: UUID = Field(description="物业授权标识")
    operator_name: str = Field(description="物业授权名称")
    is_active: bool = Field(description="当前物业授权是否启用")
    today_grant_count: int = Field(ge=0, description="今日已发放笔数（北京时间）")
    today_grant_points: str = Field(description="今日已发放总积分字符串")
    month_grant_count: int = Field(ge=0, description="本月已发放笔数（北京时间）")
    month_grant_points: str = Field(description="本月已发放总积分字符串")
    total_grant_count: int = Field(ge=0, description="累计已发放笔数")
    total_grant_points: str = Field(description="累计已发放总积分字符串")


class MerchantOrderItemSummaryRead(BaseModel):
    model_config = ConfigDict(extra="forbid")

    product_name: str = Field(description="成交商品名称")
    sku_code: str = Field(description="成交 SKU 编码")
    specifications: dict[str, str] = Field(default_factory=dict, description="成交规格快照")
    quantity: int = Field(ge=1, description="成交数量")
    unit_price: Decimal = Field(description="成交单价")
    line_amount: Decimal = Field(description="成交行小计")
    points_deduction: int = Field(default=0, ge=0, description="行分摊抵扣积分")


class MerchantDeliveryAddressRead(BaseModel):
    model_config = ConfigDict(extra="forbid")

    receiver_name: str = Field(description="收货人姓名")
    mobile: str = Field(description="收货人联系电话")
    province: str = Field(default="", description="省份名称")
    city: str = Field(default="", description="城市名称")
    district: str = Field(default="", description="区县名称")
    street_address: str = Field(default="", description="详细街道门牌号")
    full_address: str = Field(description="拼接后的完整配送地址")


class VoucherRead(BaseModel):
    order_id: UUID
    merchant_id: UUID
    status: str
    fulfillment_mode: Literal["local", "home_delivery"] = Field(
        default="local", description="订单履约方式：到店核销或送货上门"
    )
    redemption_method: Literal["code_scan", "photo_delivery", "merchant_confirm", "admin_confirm"] | None = Field(
        default=None, description="核销方式：扫码核销、拍照送达核销、商家确认送达或管理员确认完成"
    )
    delivery_proof_url: str | None = Field(default=None, description="送货上门拍照核销的送达照片公开路径")
    delivery_proof_thumb_url: str | None = Field(default=None, description="送货上门拍照核销的送达照片缩略图路径")
    code: str | None = Field(default=None, repr=False, description="仅买家本人且待核销时返回")
    qr_data_url: str | None = Field(default=None, repr=False, description="仅买家本人待核销凭证的二维码PNG")
    expires_at: datetime
    redeemed_at: datetime | None
    items: list[str] = Field(default_factory=list, description="核销记录的订单商品快照")
    order_gross_amount: Decimal | None = None
    cash_amount: Decimal | None = Field(default=None, description="消费者微信实付金额")
    points_deduction: int | None = Field(default=None, ge=0, description="订单抵扣积分数量")
    item_details: list[MerchantOrderItemSummaryRead] = Field(default_factory=list, description="结构化商品与规格明细")
    settlement_status: Literal["unsettled", "open", "paid"] | None = Field(
        default=None, description="关联应收的结算状态：unsettled待对账、open待打款、paid已结清"
    )
    settlement_id: UUID | None = Field(default=None, description="已入账时的结算批次 ID")


class RedemptionPreviewInput(LocalInput):
    code: str = Field(min_length=32, max_length=64, pattern=r"^[A-Za-z0-9_-]+$", repr=False)


class RedemptionConfirmInput(RedemptionPreviewInput):
    request_id: UUID
    order_id: UUID


class RedemptionPhotoConfirmInput(LocalInput):
    request_id: UUID = Field(description="拍照送达核销幂等请求号")
    order_id: UUID = Field(description="待核销的送货上门订单 ID")
    proof_asset_id: UUID = Field(description="商家刚上传的送达凭证照片资产 ID")


class MerchantDeliveryProofAssetRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID = Field(description="送达凭证照片资产 ID")
    url: str = Field(description="送达凭证原图公开路径")
    thumb_url: str | None = Field(default=None, description="送达凭证 480px 缩略图公开路径")


class RedemptionBatchConfirmInput(LocalInput):
    request_id: UUID = Field(description="批量确认送达幂等请求号")
    order_ids: list[UUID] = Field(
        min_length=1,
        max_length=20,
        description="待批量确认送达的送货上门订单 ID 列表（1 至 20 笔，不可重复）",
    )

    @field_validator("order_ids")
    @classmethod
    def unique_order_ids(cls, values: list[UUID]) -> list[UUID]:
        if len(set(values)) != len(values):
            raise ValueError("批量确认送达的订单不能重复")
        return values


class RedemptionBatchConfirmRead(BaseModel):
    confirmed_count: int = Field(ge=1, description="本次原子确认送达完成的订单笔数")
    total_gross_amount: Decimal = Field(description="本次确认送达订单的成交总额合计（计入商家全额应收）")
    items: list[VoucherRead] = Field(description="已完成核销的凭证结果列表")


class RedemptionPreviewRead(BaseModel):
    order_id: UUID
    merchant_id: UUID
    merchant_name: str
    fulfillment_mode: Literal["local", "home_delivery"] = Field(
        default="local", description="订单履约方式：到店核销或送货上门"
    )
    delivery_address: MerchantDeliveryAddressRead | None = Field(
        default=None, description="送货上门订单的收货地址信息，到店核销单为空"
    )
    items: list[str]
    order_gross_amount: Decimal
    expires_at: datetime
    status: str
    cash_amount: Decimal = Field(default=Decimal("0.00"), description="消费者微信实付金额")
    points_deduction: int = Field(default=0, ge=0, description="订单抵扣积分数量")
    order_created_at: datetime | None = Field(default=None, description="订单创建时间")
    item_details: list[MerchantOrderItemSummaryRead] = Field(default_factory=list, description="结构化商品与规格明细")


class ReceivableRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    merchant_id: UUID
    order_id: UUID
    gross_amount: Decimal
    cash_amount: Decimal
    points_amount: Decimal
    settlement_id: UUID | None
    created_at: datetime
    items_summary: list[str] = Field(default_factory=list, description="核销订单商品摘要")
    redeemed_at: datetime | None = Field(default=None, description="核销时间")
    settlement_status: Literal["unsettled", "open", "paid"] | None = Field(
        default=None, description="结算状态：unsettled待对账、open待打款、paid已结清"
    )


class SettlementCreate(LocalInput):
    request_id: UUID
    merchant_id: UUID
    receivable_ids: list[UUID] = Field(min_length=1, max_length=100)

    @field_validator("receivable_ids")
    @classmethod
    def unique_items(cls, values: list[UUID]) -> list[UUID]:
        if len(set(values)) != len(values):
            raise ValueError("应收条目不能重复")
        return values


class SettlementPayment(LocalInput):
    request_id: UUID
    revision: int = Field(gt=0)
    amount: Decimal = Field(ge=0, max_digits=15, decimal_places=2)
    payment_reference: str = Field(min_length=1, max_length=100)
    paid_at: datetime


class SettlementReversal(LocalInput):
    request_id: UUID
    revision: int = Field(gt=0)
    reason: str = Field(min_length=1, max_length=300)


class SettlementEventRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    request_id: UUID
    revision: int
    kind: str
    amount: Decimal
    payment_reference: str
    paid_at: datetime
    reason: str
    created_at: datetime


class SettlementRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    merchant_id: UUID
    amount: Decimal
    status: str
    request_id: UUID
    payment_reference: str | None
    paid_at: datetime | None
    revision: int
    created_at: datetime
    receivable_count: int | None = Field(default=None, ge=0, description="批次包含的核销应收笔数")


class MerchantSettlementDetailRead(SettlementRead):
    receivables: list[ReceivableRead] = Field(default_factory=list, description="该批次绑定的全部核销应收明细")
    events: list[SettlementEventRead] = Field(default_factory=list, description="不可变的付款登记与纠错冲正时间线")


class MerchantOverviewRead(BaseModel):
    model_config = ConfigDict(extra="forbid")

    merchant_id: UUID = Field(description="商家标识")
    merchant_name: str = Field(description="商家名称")
    is_active: bool = Field(description="当前商家是否启用")
    today_redeemed_count: int = Field(ge=0, description="今日已核销笔数（北京时间）")
    today_redeemed_amount: Decimal = Field(description="今日已核销成交总额")
    month_redeemed_count: int = Field(ge=0, description="本月已核销笔数（北京时间）")
    month_redeemed_amount: Decimal = Field(description="本月已核销成交总额")
    total_redeemed_count: int = Field(ge=0, description="累计已核销笔数")
    total_redeemed_amount: Decimal = Field(description="累计已核销成交总额")
    pending_voucher_count: int = Field(ge=0, description="待核销且未过期的订单总数（含到店核销与送货上门）")
    pending_home_delivery_count: int = Field(default=0, ge=0, description="待送货上门核销且未过期的订单数")
    pending_local_count: int = Field(default=0, ge=0, description="待到店核销且未过期的订单数")
    unsettled_amount: Decimal = Field(description="待平台对账组批应收总额")
    pending_payout_amount: Decimal = Field(description="已组批待平台线下打款总额")
    paid_amount: Decimal = Field(description="平台已登记线下结清总额")
    total_receivable_amount: Decimal = Field(description="累计全额应收总额")


class MerchantPendingOrderRead(BaseModel):
    model_config = ConfigDict(extra="forbid")

    order_id: UUID = Field(description="待核销订单标识")
    merchant_id: UUID = Field(description="所属商家标识")
    fulfillment_mode: Literal["local", "home_delivery"] = Field(
        default="local", description="订单履约方式：到店核销或送货上门"
    )
    delivery_address: MerchantDeliveryAddressRead | None = Field(
        default=None, description="送货上门订单的收货地址及联系电话，到店核销单恒为空"
    )
    order_gross_amount: Decimal = Field(description="完整成交总额")
    cash_amount: Decimal = Field(description="消费者微信实付")
    points_deduction: int = Field(ge=0, description="积分抵扣数量")
    paid_at: datetime = Field(description="支付成交时间")
    expires_at: datetime = Field(description="七天核销截止时间")
    buyer_display_name: str = Field(default="", description="买家脱敏称呼，不含手机号")
    items: list[str] = Field(default_factory=list, description="订单商品摘要")
    item_details: list[MerchantOrderItemSummaryRead] = Field(default_factory=list, description="结构化商品与规格明细")


class MerchantStoreSkuRead(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID = Field(description="SKU 标识")
    code: str = Field(description="SKU 编码")
    specifications: dict[str, str] = Field(default_factory=dict, description="规格组合")
    price: Decimal = Field(description="基础售价")
    max_points_deduction: int = Field(ge=0, description="单件最高可抵积分")
    available_stock: int = Field(ge=0, description="当前可售库存")


class MerchantStoreProductRead(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID = Field(description="商品标识")
    name: str = Field(description="商品名称")
    status: Literal["draft", "on_sale", "off_sale"] = Field(description="商品状态")
    cover_url: str | None = Field(default=None, description="封面原图路径")
    cover_thumb_url: str | None = Field(default=None, description="封面缩略图路径")
    total_available_stock: int = Field(ge=0, description="启用 SKU 合计可售库存")
    skus: list[MerchantStoreSkuRead] = Field(default_factory=list, description="启用且未归档 SKU 列表")


class MerchantStoreRead(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID = Field(description="商家标识")
    name: str = Field(description="商家名称")
    is_active: bool = Field(description="商家启用状态")
    logo_url: str | None = Field(default=None, description="商家 LOGO 公开路径")
    address: str = Field(description="线下消费地址")
    has_coordinates: bool = Field(description="是否已配置门店地图坐标")
    business_hours: str = Field(description="营业时间")
    public_phone: str = Field(description="公开联系电话")
    auth_phone_masked: str = Field(description="脱敏后的核销授权手机号")
    album_image_count: int = Field(ge=0, description="门店相册张数")
    on_sale_product_count: int = Field(ge=0, description="在售到店商品数")
    pending_voucher_count: int = Field(ge=0, description="当前待到店核销订单数")
