from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, File, Query, UploadFile

from app.api.commerce_router import Page, PageSize
from app.api.dependencies import AssetServiceDependency, require_admin_csrf, require_permission
from app.api.local_commerce_dependencies import (
    AdminLocalActors,
    AdminMerchantFinance,
    BasicUser,
    LocalActors,
    LocalUser,
    MerchantDeliveryProofUploader,
    MerchantFinance,
    Redemptions,
    UserLocalActors,
)
from app.core.batch import ActiveStatusBatch, BatchCompleted
from app.core.context import current_request_id
from app.core.pagination import PageResult
from app.core.response import ResponseModel, success_response
from app.domains.admin.permissions import PermissionCode
from app.domains.assets.schemas import ImageProfile, UploadScene
from app.services.local_commerce_schemas import (
    LocalRolesRead,
    MerchantDeliveryProofAssetRead,
    MerchantDetailRead,
    MerchantInput,
    MerchantOverviewRead,
    MerchantPendingOrderRead,
    MerchantRead,
    MerchantSettlementDetailRead,
    MerchantStoreProductRead,
    MerchantStoreRead,
    MerchantUpdate,
    OperatorInput,
    OperatorRead,
    OperatorUpdate,
    PhoneLookup,
    PropertyGrantCreate,
    PropertyGrantRead,
    PropertyOverviewRead,
    PropertyTargetRead,
    PublicMerchantDetailRead,
    PublicMerchantRead,
    ReceivableRead,
    RedemptionBatchConfirmInput,
    RedemptionBatchConfirmRead,
    RedemptionConfirmInput,
    RedemptionPhotoConfirmInput,
    RedemptionPreviewInput,
    RedemptionPreviewRead,
    SettlementCreate,
    SettlementEventRead,
    SettlementPayment,
    SettlementRead,
    SettlementReversal,
    VoucherRead,
)

router = APIRouter(tags=["到店商家与物业"])
Search = Annotated[str | None, Query(max_length=100)]


@router.get(
    "/merchants",
    response_model=ResponseModel[list[PublicMerchantRead]],
    summary="当前分类及名称搜索范围内的去重商家列表",
)
async def category_merchants(
    service: LocalActors, category_id: UUID | None = None, search: Annotated[str | None, Query(max_length=200)] = None
) -> ResponseModel[list[PublicMerchantRead]]:
    return success_response(data=await service.category_merchants(category_id, search), request_id=current_request_id())


@router.get(
    "/merchants/browse",
    response_model=ResponseModel[PageResult[PublicMerchantRead]],
    summary="分页浏览当前分类及商品搜索范围内的公开商家",
)
async def browse_merchants(
    service: LocalActors,
    category_id: UUID | None = None,
    search: Annotated[str | None, Query(max_length=200)] = None,
    page: Page = 1,
    page_size: PageSize = 20,
    open_now: Annotated[bool, Query(description="仅返回当前北京时间处于已填写每日营业时段内的商家")] = False,
) -> ResponseModel[PageResult[PublicMerchantRead]]:
    result = await service.category_merchant_page(
        category_id, search, page=page, page_size=page_size, open_now=open_now
    )
    return success_response(data=result, request_id=current_request_id())


@router.get(
    "/users/me/business-roles", response_model=ResponseModel[LocalRolesRead], summary="读取本人实时附加业务身份"
)
async def roles(service: LocalActors, current: BasicUser) -> ResponseModel[LocalRolesRead]:
    return success_response(data=await service.roles(current.user.id), request_id=current_request_id())


@router.get(
    "/merchants/{merchant_id}",
    response_model=ResponseModel[PublicMerchantDetailRead],
    summary="查看商家公开资料及相册",
)
async def public_merchant(merchant_id: UUID, service: LocalActors) -> ResponseModel[PublicMerchantDetailRead]:
    return success_response(data=await service.public_merchant(merchant_id), request_id=current_request_id())


@router.get(
    "/admin/merchants",
    response_model=ResponseModel[PageResult[MerchantRead]],
    summary="分页查看商家",
    dependencies=[Depends(require_permission(PermissionCode.MERCHANTS_READ))],
)
async def merchants(
    service: AdminLocalActors, page: Page = 1, page_size: PageSize = 20, search: Search = None
) -> ResponseModel[PageResult[MerchantRead]]:
    return success_response(data=await service.merchants(page, page_size, search), request_id=current_request_id())


@router.get(
    "/admin/merchants/{merchant_id}",
    response_model=ResponseModel[MerchantDetailRead],
    summary="查看单个商家详情及完整相册",
    dependencies=[Depends(require_permission(PermissionCode.MERCHANTS_READ))],
)
async def admin_merchant(merchant_id: UUID, service: AdminLocalActors) -> ResponseModel[MerchantDetailRead]:
    return success_response(data=await service.admin_merchant(merchant_id), request_id=current_request_id())


@router.post(
    "/admin/merchants",
    response_model=ResponseModel[MerchantDetailRead],
    status_code=201,
    summary="创建商家并关联可信手机号用户",
    dependencies=[Depends(require_admin_csrf), Depends(require_permission(PermissionCode.MERCHANTS_UPDATE))],
)
async def create_merchant(payload: MerchantInput, service: AdminLocalActors) -> ResponseModel[MerchantDetailRead]:
    return success_response(data=await service.save_merchant(payload), request_id=current_request_id())


@router.put(
    "/admin/merchants/{merchant_id}",
    response_model=ResponseModel[MerchantDetailRead],
    summary="修改商家资料、相册与核销授权",
    dependencies=[Depends(require_admin_csrf), Depends(require_permission(PermissionCode.MERCHANTS_UPDATE))],
)
async def update_merchant(
    merchant_id: UUID, payload: MerchantUpdate, service: AdminLocalActors
) -> ResponseModel[MerchantDetailRead]:
    return success_response(data=await service.save_merchant(payload, merchant_id), request_id=current_request_id())


@router.patch(
    "/admin/merchants/status/batch",
    response_model=ResponseModel[BatchCompleted],
    summary="原子批量启停商家",
    dependencies=[Depends(require_admin_csrf), Depends(require_permission(PermissionCode.MERCHANTS_UPDATE))],
)
async def merchant_status(payload: ActiveStatusBatch, service: AdminLocalActors) -> ResponseModel[BatchCompleted]:
    return success_response(data=await service.status_batch(payload, merchant=True), request_id=current_request_id())


@router.get(
    "/admin/property-operators",
    response_model=ResponseModel[PageResult[OperatorRead]],
    summary="分页查看物业授权",
    dependencies=[Depends(require_permission(PermissionCode.PROPERTY_OPERATORS_READ))],
)
async def operators(
    service: AdminLocalActors, page: Page = 1, page_size: PageSize = 20, search: Search = None
) -> ResponseModel[PageResult[OperatorRead]]:
    return success_response(data=await service.operators(page, page_size, search), request_id=current_request_id())


@router.get(
    "/admin/property-operators/{operator_id}",
    response_model=ResponseModel[OperatorRead],
    summary="查看单个物业授权详情",
    dependencies=[Depends(require_permission(PermissionCode.PROPERTY_OPERATORS_READ))],
)
async def admin_operator(operator_id: UUID, service: AdminLocalActors) -> ResponseModel[OperatorRead]:
    return success_response(data=await service.admin_operator(operator_id), request_id=current_request_id())


@router.post(
    "/admin/property-operators",
    response_model=ResponseModel[OperatorRead],
    status_code=201,
    summary="创建物业手机号授权",
    dependencies=[Depends(require_admin_csrf), Depends(require_permission(PermissionCode.PROPERTY_OPERATORS_UPDATE))],
)
async def create_operator(payload: OperatorInput, service: AdminLocalActors) -> ResponseModel[OperatorRead]:
    return success_response(data=await service.save_operator(payload), request_id=current_request_id())


@router.put(
    "/admin/property-operators/{operator_id}",
    response_model=ResponseModel[OperatorRead],
    summary="编辑物业授权",
    dependencies=[Depends(require_admin_csrf), Depends(require_permission(PermissionCode.PROPERTY_OPERATORS_UPDATE))],
)
async def update_operator(
    operator_id: UUID, payload: OperatorUpdate, service: AdminLocalActors
) -> ResponseModel[OperatorRead]:
    return success_response(data=await service.save_operator(payload, operator_id), request_id=current_request_id())


@router.patch(
    "/admin/property-operators/status/batch",
    response_model=ResponseModel[BatchCompleted],
    summary="原子批量启停物业授权",
    dependencies=[Depends(require_admin_csrf), Depends(require_permission(PermissionCode.PROPERTY_OPERATORS_UPDATE))],
)
async def operator_status(payload: ActiveStatusBatch, service: AdminLocalActors) -> ResponseModel[BatchCompleted]:
    return success_response(data=await service.status_batch(payload, merchant=False), request_id=current_request_id())


@router.post(
    "/admin/property-operators/lookup-user",
    response_model=ResponseModel[PropertyTargetRead],
    summary="按完整手机号查询可绑定用户",
    dependencies=[Depends(require_admin_csrf), Depends(require_permission(PermissionCode.PROPERTY_OPERATORS_READ))],
)
async def admin_lookup(payload: PhoneLookup, service: AdminLocalActors) -> ResponseModel[PropertyTargetRead]:
    return success_response(data=await service.lookup_target(payload.phone_e164), request_id=current_request_id())


@router.post(
    "/property/points/lookup-user", response_model=ResponseModel[PropertyTargetRead], summary="物业按手机号查询发分目标"
)
async def lookup(payload: PhoneLookup, service: LocalActors, current: LocalUser) -> ResponseModel[PropertyTargetRead]:
    return success_response(
        data=await service.lookup_target(payload.phone_e164, actor_id=current.user.id), request_id=current_request_id()
    )


@router.post(
    "/property/points/grants",
    response_model=ResponseModel[PropertyGrantRead],
    status_code=201,
    summary="物业幂等发放积分，不累计升级资格",
)
async def grant(
    payload: PropertyGrantCreate, service: UserLocalActors, current: LocalUser
) -> ResponseModel[PropertyGrantRead]:
    return success_response(data=await service.grant_points(current.user.id, payload), request_id=current_request_id())


@router.get(
    "/property/points/grants/by-request/{request_id}",
    response_model=ResponseModel[PropertyGrantRead],
    summary="找回原积分发放请求结果",
)
async def grant_request(request_id: UUID, service: LocalActors, current: LocalUser) -> ResponseModel[PropertyGrantRead]:
    return success_response(
        data=await service.grant_by_request(current.user.id, request_id), request_id=current_request_id()
    )


@router.get(
    "/property/overview",
    response_model=ResponseModel[PropertyOverviewRead],
    summary="查看本人物业积分发放聚合概览",
)
async def property_overview(service: LocalActors, current: LocalUser) -> ResponseModel[PropertyOverviewRead]:
    return success_response(data=await service.property_overview(current.user.id), request_id=current_request_id())


@router.get(
    "/property/points/grants",
    response_model=ResponseModel[PageResult[PropertyGrantRead]],
    summary="查询本人物业发放记录",
)
async def grants(
    service: LocalActors,
    current: LocalUser,
    page: Page = 1,
    page_size: PageSize = 20,
    date_range: Literal["all", "today", "7d", "month"] = "all",
    phone: Annotated[
        str | None, Query(max_length=32, description="按受赠会员完整手机号精确筛选，支持 11 位或 E.164")
    ] = None,
) -> ResponseModel[PageResult[PropertyGrantRead]]:
    return success_response(
        data=await service.grants(current.user.id, page, page_size, date_range=date_range, phone=phone),
        request_id=current_request_id(),
    )


@router.get(
    "/orders/{order_id}/redemption", response_model=ResponseModel[VoucherRead], summary="买家读取本人整单核销凭证"
)
async def buyer_voucher(order_id: UUID, service: Redemptions, current: LocalUser) -> ResponseModel[VoucherRead]:
    return success_response(
        data=await service.buyer_voucher(current.user.id, order_id), request_id=current_request_id()
    )


@router.post(
    "/merchant/redemptions/preview",
    response_model=ResponseModel[RedemptionPreviewRead],
    summary="商家预览核销码，不执行核销",
)
async def redemption_preview(
    payload: RedemptionPreviewInput, service: Redemptions, current: LocalUser
) -> ResponseModel[RedemptionPreviewRead]:
    return success_response(data=await service.preview(current.user.id, payload.code), request_id=current_request_id())


@router.post("/merchant/redemptions/confirm", response_model=ResponseModel[VoucherRead], summary="所属商家确认整单核销")
async def redemption_confirm(
    payload: RedemptionConfirmInput, service: Redemptions, current: LocalUser
) -> ResponseModel[VoucherRead]:
    return success_response(data=await service.confirm(current.user.id, payload), request_id=current_request_id())


@router.post(
    "/merchant/delivery-proof-assets",
    response_model=ResponseModel[MerchantDeliveryProofAssetRead],
    status_code=201,
    summary="启用商家上传送货上门送达凭证照片",
    description="仅限小程序已绑定手机号的启用商家上传 delivery_proof 静态图片；自动压缩为 WebP 并生成 480px 缩略图。",
)
async def upload_delivery_proof_asset(
    file: Annotated[UploadFile, File(description="送货上门送达凭证照片")],
    uploader: MerchantDeliveryProofUploader,
    service: AssetServiceDependency,
) -> ResponseModel[MerchantDeliveryProofAssetRead]:
    asset = await service.upload(
        source=file.file,
        original_name=file.filename or "",
        scene=UploadScene.DELIVERY_PROOF,
        uploader=uploader,
        image_profile=ImageProfile.DELIVERY_PROOF,
    )
    return success_response(
        data=MerchantDeliveryProofAssetRead.model_validate(asset),
        request_id=current_request_id(),
        message="送达照片上传成功",
    )


@router.post(
    "/merchant/redemptions/photo-confirm",
    response_model=ResponseModel[VoucherRead],
    summary="送货上门订单商家拍照自动核销",
)
async def redemption_photo_confirm(
    payload: RedemptionPhotoConfirmInput, service: Redemptions, current: LocalUser
) -> ResponseModel[VoucherRead]:
    return success_response(
        data=await service.photo_confirm(current.user.id, payload),
        request_id=current_request_id(),
        message="送达照片核销完成",
    )


@router.post(
    "/merchant/redemptions/batch-confirm",
    response_model=ResponseModel[RedemptionBatchConfirmRead],
    summary="送货上门订单商家批量免拍照确认送达",
    description="仅允许所属启用商家批量完成 1 至 20 笔送货上门订单，单事务全有或全无并支持按原请求号幂等重试。",
)
async def redemption_batch_confirm(
    payload: RedemptionBatchConfirmInput, service: Redemptions, current: LocalUser
) -> ResponseModel[RedemptionBatchConfirmRead]:
    return success_response(
        data=await service.batch_confirm(current.user.id, payload),
        request_id=current_request_id(),
        message="批量确认送达完成",
    )


@router.get(
    "/merchant/overview",
    response_model=ResponseModel[MerchantOverviewRead],
    summary="查看本商家经营与财务聚合概览",
)
async def merchant_overview(service: Redemptions, current: LocalUser) -> ResponseModel[MerchantOverviewRead]:
    return success_response(data=await service.overview(current.user.id), request_id=current_request_id())


@router.get(
    "/merchant/pending-orders",
    response_model=ResponseModel[PageResult[MerchantPendingOrderRead]],
    summary="分页查看本商家待核销订单（到店核销与送货上门）",
)
async def merchant_pending_orders(
    service: Redemptions,
    current: LocalUser,
    page: Page = 1,
    page_size: PageSize = 20,
    sort: Literal["expiring", "newest"] = "expiring",
    fulfillment_mode: Annotated[
        Literal["local", "home_delivery"] | None,
        Query(description="按订单履约方式筛选：到店核销（local）或送货上门（home_delivery）"),
    ] = None,
) -> ResponseModel[PageResult[MerchantPendingOrderRead]]:
    return success_response(
        data=await service.pending_orders(
            current.user.id, page, page_size, sort=sort, fulfillment_mode=fulfillment_mode
        ),
        request_id=current_request_id(),
    )


@router.get(
    "/merchant/store",
    response_model=ResponseModel[MerchantStoreRead],
    summary="只读查看本商家门店资料快照",
)
async def own_merchant_store(service: LocalActors, current: LocalUser) -> ResponseModel[MerchantStoreRead]:
    return success_response(data=await service.own_store(current.user.id), request_id=current_request_id())


@router.get(
    "/merchant/products",
    response_model=ResponseModel[PageResult[MerchantStoreProductRead]],
    summary="分页只读查看本商家在售商品及 SKU 库存与积分上限",
)
async def own_merchant_products(
    service: LocalActors, current: LocalUser, page: Page = 1, page_size: PageSize = 20
) -> ResponseModel[PageResult[MerchantStoreProductRead]]:
    return success_response(
        data=await service.own_products(current.user.id, page, page_size),
        request_id=current_request_id(),
    )


@router.get(
    "/merchant/redemptions", response_model=ResponseModel[PageResult[VoucherRead]], summary="查看本商家整单核销记录"
)
async def redemption_records(
    service: Redemptions,
    current: LocalUser,
    page: Page = 1,
    page_size: PageSize = 20,
    date_range: Literal["all", "today", "7d", "month"] = "all",
    order_search: Annotated[str | None, Query(max_length=64, description="按订单 ID 子串筛选")] = None,
) -> ResponseModel[PageResult[VoucherRead]]:
    return success_response(
        data=await service.records(current.user.id, page, page_size, date_range=date_range, order_search=order_search),
        request_id=current_request_id(),
    )


@router.get(
    "/merchant/receivables", response_model=ResponseModel[PageResult[ReceivableRead]], summary="商家查看本人全额应收"
)
async def own_receivables(
    service: MerchantFinance,
    current: LocalUser,
    page: Page = 1,
    page_size: PageSize = 20,
    status: Literal["unsettled", "settled"] | None = None,
) -> ResponseModel[PageResult[ReceivableRead]]:
    return success_response(
        data=await service.receivables(page, page_size, None, current.user.id, status=status),
        request_id=current_request_id(),
    )


@router.get(
    "/merchant/settlements", response_model=ResponseModel[PageResult[SettlementRead]], summary="商家查看本人结算"
)
async def own_settlements(
    service: MerchantFinance,
    current: LocalUser,
    page: Page = 1,
    page_size: PageSize = 20,
    status: Literal["open", "paid"] | None = None,
) -> ResponseModel[PageResult[SettlementRead]]:
    return success_response(
        data=await service.settlements(page, page_size, None, current.user.id, status=status),
        request_id=current_request_id(),
    )


@router.get(
    "/merchant/settlements/{settlement_id}",
    response_model=ResponseModel[MerchantSettlementDetailRead],
    summary="商家查看单个结算批次明细及付款冲正历史",
)
async def own_settlement_detail(
    settlement_id: UUID, service: MerchantFinance, current: LocalUser
) -> ResponseModel[MerchantSettlementDetailRead]:
    return success_response(
        data=await service.own_settlement_detail(current.user.id, settlement_id),
        request_id=current_request_id(),
    )


@router.get(
    "/admin/merchant-receivables",
    response_model=ResponseModel[PageResult[ReceivableRead]],
    summary="后台商家全额应收台账",
    dependencies=[Depends(require_permission(PermissionCode.MERCHANT_SETTLEMENTS_READ))],
)
async def receivables(
    service: AdminMerchantFinance,
    page: Page = 1,
    page_size: PageSize = 20,
    merchant_id: UUID | None = None,
    phone: Annotated[str | None, Query(max_length=32, description="按商家核销手机号筛选，支持 11 位或 E.164")] = None,
) -> ResponseModel[PageResult[ReceivableRead]]:
    return success_response(
        data=await service.receivables(page, page_size, merchant_id, phone=phone), request_id=current_request_id()
    )


@router.get(
    "/admin/merchant-settlements",
    response_model=ResponseModel[PageResult[SettlementRead]],
    summary="后台商家结算批次",
    dependencies=[Depends(require_permission(PermissionCode.MERCHANT_SETTLEMENTS_READ))],
)
async def settlements(
    service: AdminMerchantFinance,
    page: Page = 1,
    page_size: PageSize = 20,
    merchant_id: UUID | None = None,
    phone: Annotated[str | None, Query(max_length=32, description="按商家核销手机号筛选，支持 11 位或 E.164")] = None,
) -> ResponseModel[PageResult[SettlementRead]]:
    return success_response(
        data=await service.settlements(page, page_size, merchant_id, phone=phone), request_id=current_request_id()
    )


@router.post(
    "/admin/merchant-settlements",
    response_model=ResponseModel[SettlementRead],
    status_code=201,
    summary="以完整未结算应收创建对账批次",
    dependencies=[Depends(require_admin_csrf), Depends(require_permission(PermissionCode.MERCHANT_SETTLEMENTS_UPDATE))],
)
async def create_settlement(payload: SettlementCreate, service: AdminMerchantFinance) -> ResponseModel[SettlementRead]:
    return success_response(data=await service.create(payload), request_id=current_request_id())


@router.post(
    "/admin/merchant-settlements/{settlement_id}/payment",
    response_model=ResponseModel[SettlementRead],
    summary="登记线下全额打款事实",
    dependencies=[Depends(require_admin_csrf), Depends(require_permission(PermissionCode.MERCHANT_SETTLEMENTS_UPDATE))],
)
async def pay_settlement(
    settlement_id: UUID, payload: SettlementPayment, service: AdminMerchantFinance
) -> ResponseModel[SettlementRead]:
    return success_response(data=await service.pay(settlement_id, payload), request_id=current_request_id())


@router.get(
    "/admin/merchant-settlements/{settlement_id}/history",
    response_model=ResponseModel[list[SettlementEventRead]],
    summary="查看不可变付款及冲正历史",
    dependencies=[Depends(require_permission(PermissionCode.MERCHANT_SETTLEMENTS_READ))],
)
async def settlement_history(
    settlement_id: UUID, service: AdminMerchantFinance
) -> ResponseModel[list[SettlementEventRead]]:
    return success_response(data=await service.history(settlement_id), request_id=current_request_id())


@router.post(
    "/admin/merchant-settlements/{settlement_id}/reversal",
    response_model=ResponseModel[SettlementRead],
    summary="冲正错误付款登记，保留历史且不操作实际资金",
    dependencies=[Depends(require_admin_csrf), Depends(require_permission(PermissionCode.MERCHANT_SETTLEMENTS_UPDATE))],
)
async def reverse_settlement(
    settlement_id: UUID, payload: SettlementReversal, service: AdminMerchantFinance
) -> ResponseModel[SettlementRead]:
    return success_response(data=await service.reverse(settlement_id, payload), request_id=current_request_id())
