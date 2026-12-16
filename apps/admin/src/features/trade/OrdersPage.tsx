import type { AdminOrderStatusUpdate, AdminOrderSummary, FulfillmentRead, OrderRead } from "@pinjie/api-client";
import { EditOutlined, EyeOutlined, SendOutlined } from "@ant-design/icons";
import { history } from "@umijs/max";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Descriptions, Drawer, Form, Image, Input, Radio, Space, Tag, App } from "antd";
import { useMemo, useState } from "react";

import { EditorModal } from "@/components/EditorModal";
import { CommerceList } from "@/components/CommerceList";
import { PageFrame, QueryState, formatTime } from "@/components/PageFrame";
import { ResourceTable } from "@/components/ResourceTable";
import { canAccess, useCurrentAdmin } from "@/features/auth";
import { commerceApi } from "@/lib/api/commerce";
import { errorMessage } from "@/lib/api/http";

type StatusChangeTarget = {
  id: string;
  status: string;
  fulfillment_mode: string;
  fulfillment_status: string | null | undefined;
  revision: number;
  order_gross_amount: string;
  total_amount: string;
  points_deduction: number;
};

type StatusOption = {
  value: AdminOrderStatusUpdate["target_status"];
  label: string;
  description: string;
  defaultReason: string;
};

function formatOrderTypeLabel(fulfillmentMode: string, productType: string): { text: string; color?: string } {
  if (fulfillmentMode === "home_delivery") return { text: "送货上门", color: "blue" };
  if (fulfillmentMode === "local") return { text: "到店核销", color: "cyan" };
  return { text: productType === "physical" ? "历史实物" : "历史虚拟" };
}

function formatOrderStatusTag(
  orderStatus: string,
  fulfillmentStatus: string | null | undefined,
  fulfillmentMode: string,
): { text: string; color?: string } {
  if (orderStatus === "pending_payment") return { text: "待付款", color: "orange" };
  if (orderStatus === "cancelled") return { text: "已取消", color: "default" };
  if (orderStatus === "paid") {
    if (fulfillmentStatus === "awaiting_delivery") {
      return fulfillmentMode === "home_delivery"
        ? { text: "待送货", color: "blue" }
        : fulfillmentMode === "local"
          ? { text: "待核销", color: "cyan" }
          : { text: "待交付", color: "blue" };
    }
    if (fulfillmentStatus === "delivered") {
      return fulfillmentMode === "home_delivery"
        ? { text: "已送达", color: "green" }
        : fulfillmentMode === "local"
          ? { text: "已核销", color: "green" }
          : { text: "已完成", color: "green" };
    }
    if (fulfillmentStatus === "cancelled") return { text: "已退款", color: "purple" };
    if (fulfillmentStatus === "awaiting_shipment") return { text: "待发货", color: "gold" };
    if (fulfillmentStatus === "shipped") return { text: "已发货", color: "processing" };
    return { text: "已付款", color: "blue" };
  }
  return { text: orderStatus };
}

function getAllowedStatusOptions(target: StatusChangeTarget): StatusOption[] {
  if (target.status === "pending_payment") {
    return [
      {
        value: "paid",
        label: "更新为「已付款」",
        description: "人工确认收款：扣减冻结积分、确认库存占用并生成待送货/待核销履约单及 7 天有效凭证。",
        defaultReason: "后台人工确认收款",
      },
      {
        value: "cancelled",
        label: "更新为「已取消」",
        description: "关闭待付款订单，释放冻结积分、占用库存与限购名额。",
        defaultReason: "后台人工取消待付款订单",
      },
    ];
  }
  if (target.status === "paid") {
    if (
      (target.fulfillment_mode === "home_delivery" || target.fulfillment_mode === "local") &&
      target.fulfillment_status === "awaiting_delivery"
    ) {
      const isHome = target.fulfillment_mode === "home_delivery";
      return [
        {
          value: "delivered",
          label: isHome ? "更新为「已送达 / 已完成」" : "更新为「已核销 / 已完成」",
          description: "完成整单核销并计入商家全额应收，同时排期分佣结算，提交后不可撤销。",
          defaultReason: isHome ? "核实已送达，管理员代确认完成" : "核实已到店消费，管理员代确认核销",
        },
      ];
    }
    if (target.fulfillment_mode === "legacy" && target.fulfillment_status === "shipped") {
      return [
        {
          value: "delivered",
          label: "更新为「已完成（确认签收）」",
          description: "将历史已发货实物订单推进至已签收完成并排期分佣结算。",
          defaultReason: "管理员代确认收货完成",
        },
      ];
    }
  }
  return [];
}

function OrderStatusModal({
  target,
  close,
  done,
}: {
  target: StatusChangeTarget;
  close: () => void;
  done: () => Promise<void>;
}) {
  const { message } = App.useApp();
  const options = useMemo(() => getAllowedStatusOptions(target), [target]);
  const initialOption = options[0];
  const [form] = Form.useForm<{ target_status: AdminOrderStatusUpdate["target_status"]; reason: string }>();
  const [selectedStatus, setSelectedStatus] = useState<AdminOrderStatusUpdate["target_status"] | undefined>(
    initialOption?.value,
  );
  const currentStatusMeta = formatOrderStatusTag(target.status, target.fulfillment_status, target.fulfillment_mode);
  const currentOption = options.find((item) => item.value === selectedStatus) ?? initialOption;

  return (
    <EditorModal
      title="更改订单状态"
      width={600}
      blocked={options.length === 0}
      onClose={close}
      onSave={async () => {
        const values = await form.validateFields();
        const reason = values.reason.trim();
        if (!reason) throw new Error("请填写操作说明");
        await commerceApi.updateOrderStatus(target.id, {
          target_status: values.target_status,
          revision: target.revision,
          reason,
        });
        message.success("订单状态已更新");
        await done();
        close();
      }}
    >
      <Descriptions
        size="small"
        column={1}
        bordered
        style={{ marginBottom: 16 }}
        items={[
          { key: "id", label: "订单号", children: target.id },
          {
            key: "current",
            label: "当前状态",
            children: <Tag color={currentStatusMeta.color}>{currentStatusMeta.text}</Tag>,
          },
          {
            key: "amount",
            label: "金额与积分",
            children: `成交总额 ¥${target.order_gross_amount} · 积分抵扣 ${target.points_deduction} · 现金应付 ¥${target.total_amount}`,
          },
        ]}
      />
      <Form
        form={form}
        layout="vertical"
        initialValues={{
          target_status: initialOption?.value,
          reason: initialOption?.defaultReason ?? "",
        }}
      >
        <Form.Item
          name="target_status"
          label="选择目标状态"
          rules={[{ required: true, message: "请选择目标状态" }]}
        >
          <Radio.Group
            style={{ width: "100%" }}
            onChange={(event) => {
              const nextStatus = event.target.value as AdminOrderStatusUpdate["target_status"];
              const prevDefault = currentOption?.defaultReason ?? "";
              const nextOpt = options.find((item) => item.value === nextStatus);
              setSelectedStatus(nextStatus);
              const existingReason = String(form.getFieldValue("reason") ?? "").trim();
              if (!existingReason || existingReason === prevDefault) {
                form.setFieldValue("reason", nextOpt?.defaultReason ?? "");
              }
            }}
          >
            <Space direction="vertical" style={{ width: "100%" }} size={10}>
              {options.map((opt) => (
                <Radio key={opt.value} value={opt.value} style={{ alignItems: "flex-start" }}>
                  <div>
                    <div style={{ fontWeight: 600 }}>{opt.label}</div>
                    <div style={{ fontSize: 12, color: "rgba(0, 0, 0, 0.55)", marginTop: 2 }}>{opt.description}</div>
                  </div>
                </Radio>
              ))}
            </Space>
          </Radio.Group>
        </Form.Item>
        <Form.Item
          name="reason"
          label="操作说明 / 备注"
          rules={[{ required: true, whitespace: true, max: 200, message: "请填写 1 至 200 字的操作说明" }]}
        >
          <Input maxLength={200} showCount placeholder="请填写状态变更依据，将写入订单事件与审计日志" />
        </Form.Item>
      </Form>
      <Alert
        type="warning"
        showIcon
        title="提交后将同步更新积分、库存、履约凭证或商家应收，并写入管理员审计日志，不支持反向回退。"
      />
    </EditorModal>
  );
}

function formatAddressSnapshot(snapshot: Record<string, unknown> | null | undefined): string {
  if (!snapshot) return "无收货地址";
  const receiver = typeof snapshot.receiver_name === "string" ? snapshot.receiver_name.trim() : "";
  const mobile = typeof snapshot.mobile === "string" ? snapshot.mobile.trim() : "";
  const province = typeof snapshot.province === "string" ? snapshot.province.trim() : "";
  const city = typeof snapshot.city === "string" ? snapshot.city.trim() : "";
  const district = typeof snapshot.district === "string" ? snapshot.district.trim() : "";
  const street = typeof snapshot.street_address === "string" ? snapshot.street_address.trim() : "";
  const region = `${province}${city}${district}`.trim();
  const parts = [receiver, mobile, `${region} ${street}`.trim()].filter(Boolean);
  return parts.length ? parts.join(" · ") : JSON.stringify(snapshot);
}

function FulfillmentEditor({ order, current, close, done }: { order: OrderRead; current: FulfillmentRead; close: () => void; done: () => Promise<void> }) {
  const { message } = App.useApp();
  const [form] = Form.useForm<{ carrier?: string; tracking_number?: string; delivery_reference?: string }>();
  const physical = current.product_type === "physical";
  return <EditorModal title={physical ? "管理员发货" : "完成虚拟交付"} onClose={close} onSave={async () => {
    const values = await form.validateFields();
    if (physical) {
      if (!values.carrier?.trim() || !values.tracking_number?.trim()) throw new Error("请填写物流公司和单号");
      await commerceApi.ship(order.id, { carrier: values.carrier.trim(), tracking_number: values.tracking_number.trim(), revision: current.revision });
    } else {
      if (!values.delivery_reference?.trim()) throw new Error("请填写交付凭证引用");
      await commerceApi.deliverVirtual(order.id, { delivery_reference: values.delivery_reference.trim(), revision: current.revision });
    }
    message.success(physical ? "已提交发货" : "已完成虚拟交付"); await done(); close();
  }}>
    <Alert type="info" title="提交时会重新校验订单状态与履约版本，冲突时保留当前输入。" />
    <Form form={form} layout="vertical">
      {physical ? <><Form.Item name="carrier" label="物流公司" rules={[{ required: true, whitespace: true, max: 80 }]}><Input maxLength={80} /></Form.Item><Form.Item name="tracking_number" label="物流单号" rules={[{ required: true, whitespace: true, max: 120 }]}><Input maxLength={120} /></Form.Item></> : <Form.Item name="delivery_reference" label="交付凭证引用" rules={[{ required: true, whitespace: true, max: 200 }]}><Input.TextArea rows={4} maxLength={200} /></Form.Item>}
    </Form>
  </EditorModal>;
}

function OrderDetail({ id, close }: { id: string; close: () => void }) {
  const { message } = App.useApp();
  const admin = useCurrentAdmin();
  const client = useQueryClient();
  const order = useQuery({ queryKey: ["commerce-order", id], queryFn: () => commerceApi.order(id) });
  const fulfillment = useQuery({ queryKey: ["commerce-fulfillment", id], queryFn: () => commerceApi.fulfillment(id), enabled: order.data?.status === "paid" });
  const [edit, setEdit] = useState<{ order: OrderRead; current: FulfillmentRead }>();
  const [statusTarget, setStatusTarget] = useState<StatusChangeTarget>();
  const [accepting, setAccepting] = useState(false);
  const canUpdateStatus = canAccess(admin, "orders:update-status");
  const refresh = async () => { await Promise.all([order.refetch(), fulfillment.refetch(), client.invalidateQueries({ queryKey: ["commerce-orders"] })]); };
  const detailStatusTarget: StatusChangeTarget | null = order.data
    ? {
        id: order.data.id,
        status: order.data.status,
        fulfillment_mode: order.data.fulfillment_mode,
        fulfillment_status: fulfillment.data?.status ?? null,
        revision: order.data.revision,
        order_gross_amount: order.data.order_gross_amount,
        total_amount: order.data.total_amount,
        points_deduction: order.data.points_deduction,
      }
    : null;
  const detailStatusOptions = detailStatusTarget ? getAllowedStatusOptions(detailStatusTarget) : [];
  return <Drawer
    open
    size={900}
    title="订单详情"
    onClose={close}
    extra={canUpdateStatus && detailStatusTarget && detailStatusOptions.length > 0 ? (
      <Button type="primary" icon={<EditOutlined />} onClick={() => setStatusTarget(detailStatusTarget)}>
        更改状态
      </Button>
    ) : undefined}
  >
    <QueryState loading={order.isLoading || fulfillment.isLoading} error={(() => {
      if (order.error) return errorMessage(order.error);
      if (fulfillment.error) return errorMessage(fulfillment.error);
      return undefined;
    })()} onRetry={() => { void order.refetch(); void fulfillment.refetch(); }} />
    {order.data && (() => {
      const isMerchantOrder = order.data.fulfillment_mode === "local" || order.data.fulfillment_mode === "home_delivery";
      const isHomeDelivery = order.data.fulfillment_mode === "home_delivery";
      const orderTypeMeta = formatOrderTypeLabel(order.data.fulfillment_mode, order.data.product_type);
      const statusMeta = formatOrderStatusTag(order.data.status, fulfillment.data?.status, order.data.fulfillment_mode);
      const redemptionLabel = order.data.redemption_method === "photo_delivery"
        ? "拍照送达自动核销"
        : order.data.redemption_method === "merchant_confirm"
          ? "商家确认送达（批量核销）"
          : order.data.redemption_method === "admin_confirm"
            ? "管理员确认完成"
            : order.data.redemption_method === "code_scan"
              ? "当面扫码核销"
              : null;
      return <>
      <Descriptions
        column={{ xs: 1, sm: 2 }}
        items={[
          { key: "id", label: "订单号", children: order.data.id },
          { key: "status", label: "状态", children: <Tag color={statusMeta.color}>{statusMeta.text}</Tag> },
          {
            key: "type",
            label: "订单类型",
            children: <Tag color={orderTypeMeta.color}>{orderTypeMeta.text}</Tag>,
          },
          {
            key: "amount",
            label: isMerchantOrder ? "成交与应付" : "应付金额",
            children: isMerchantOrder
              ? `成交 ¥${order.data.order_gross_amount} · 积分抵扣 ${order.data.points_deduction} · 现金应付 ¥${order.data.total_amount}`
              : `¥${order.data.total_amount}`,
          },
          { key: "created", label: "创建时间", children: formatTime(order.data.created_at) },
          isHomeDelivery
            ? { key: "address", label: "送货地址", children: formatAddressSnapshot(order.data.address_snapshot) }
            : order.data.fulfillment_mode === "local"
              ? { key: "fulfillment", label: "履约方式", children: "到店整单核销（无收货地址）" }
              : {
                  key: "address",
                  label: "收货快照",
                  children: formatAddressSnapshot(order.data.address_snapshot),
                },
          ...(redemptionLabel ? [{ key: "redemption_method", label: "核销方式", children: redemptionLabel }] : []),
        ]}
      />
      {isMerchantOrder && (
        <Alert
          type="info"
          title={
            isHomeDelivery
              ? `送货上门（免运费） · 成交总额 ¥${order.data.order_gross_amount} · 积分抵扣 ${order.data.points_deduction} · 微信应付 ¥${order.data.total_amount}`
              : `到店整单核销 · 成交总额 ¥${order.data.order_gross_amount} · 积分抵扣 ${order.data.points_deduction} · 微信应付 ¥${order.data.total_amount}`
          }
          description={
            isHomeDelivery
              ? "由所属商家免费配送（大多统一送至小区物业代收点自取，少数直接送货到家），支持拍照送达核销或商家批量确认送达；未核销七天自动整单退款。"
              : "由所属商家核销，未核销七天自动整单退款。"
          }
        />
      )}
      {order.data.delivery_proof_url && (
        <Alert
          type="success"
          showIcon
          title="送货上门拍照核销凭证"
          description={
            <Space direction="vertical" size={8} style={{ marginTop: 4 }}>
              <span>商家于送达后上传的实拍留证照片（点击查看大图）：</span>
              <Image
                src={order.data.delivery_proof_thumb_url ?? order.data.delivery_proof_url}
                preview={{ src: order.data.delivery_proof_url }}
                width={160}
                alt="送货上门送达凭证照片"
                style={{ borderRadius: 8, objectFit: "cover" }}
              />
            </Space>
          }
        />
      )}
      {order.data && !isMerchantOrder && order.data.status === "paid" && order.data.acceptance_status === "pending" && canAccess(admin, "orders:accept") && (
        <Button
          loading={accepting}
          onClick={async () => {
            setAccepting(true);
            try {
              await commerceApi.acceptOrder(order.data!.id, { revision: order.data!.revision });
              message.success("已接单");
              await refresh();
            } catch (err) {
              message.error(errorMessage(err));
            } finally {
              setAccepting(false);
            }
          }}
        >
          接单
        </Button>
      )}
      {fulfillment.data && (
        <Alert
          type="info"
          showIcon
          title={`履约状态：${isMerchantOrder && fulfillment.data.status === "awaiting_delivery" ? (isHomeDelivery ? "待送货核销" : "待到店核销") : fulfillment.data.status}`}
          action={!isMerchantOrder && canAccess(admin, fulfillment.data.product_type === "physical" ? "fulfillments:ship" : "fulfillments:deliver-virtual") && ["awaiting_shipment", "awaiting_delivery"].includes(fulfillment.data.status) ? <Button icon={<SendOutlined />} onClick={() => { if (order.data && fulfillment.data) setEdit({ order: order.data, current: fulfillment.data }); }}>{fulfillment.data.product_type === "physical" ? "发货" : "完成交付"}</Button> : undefined}
        />
      )}
      <ResourceTable title="订单明细" rows={order.data.items} loading={false} retry={order.refetch} columns={[{ title: "商品", dataIndex: "product_name" }, { title: "SKU", dataIndex: "sku_code" }, { title: "规格", render: (_, row) => Object.entries(row.specifications ?? {}).map(([k, v]) => `${k}：${v}`).join(" / ") || "默认" }, { title: "数量", dataIndex: "quantity" }, { title: "单价", render: (_, row) => `¥${row.unit_price}` }, { title: "小计", render: (_, row) => `¥${row.line_amount}` }]} />
    </>;
    })()}
    {edit && <FulfillmentEditor order={edit.order} current={edit.current} close={() => setEdit(undefined)} done={refresh} />}
    {statusTarget && <OrderStatusModal target={statusTarget} close={() => setStatusTarget(undefined)} done={refresh} />}
  </Drawer>;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function readUserIdFromSearch(search: string): string | undefined {
  const raw = new URLSearchParams(search).get("user_id")?.trim() ?? "";
  return UUID_PATTERN.test(raw) ? raw : undefined;
}

export function OrdersPage() {
  const admin = useCurrentAdmin();
  const client = useQueryClient();
  const canUpdateStatus = canAccess(admin, "orders:update-status");
  const [detail, setDetail] = useState<string>();
  const [statusTarget, setStatusTarget] = useState<StatusChangeTarget>();
  const initialFilters = useMemo(() => {
    const userId = readUserIdFromSearch(history.location.search);
    return userId ? { user_id: userId } : undefined;
  }, []);
  const toStatusTarget = (row: AdminOrderSummary): StatusChangeTarget => ({
    id: row.id,
    status: row.status,
    fulfillment_mode: row.fulfillment_mode,
    fulfillment_status: row.fulfillment_status,
    revision: row.revision ?? 1,
    order_gross_amount: row.order_gross_amount,
    total_amount: row.total_amount,
    points_deduction: row.points_deduction,
  });
  return <PageFrame title="订单管理" description="查看订单快照、到店核销与送货上门履约进度，按权限执行受控订单状态更改与历史订单交付。">
    <CommerceList resource="orders" title="订单" load={commerceApi.orders} initialFilters={initialFilters} fields={[
      { name: "record_id", label: "订单号" }, { name: "user_id", label: "用户" },
      { name: "status", label: "订单状态", options: [{ label: "待付款", value: "pending_payment" }, { label: "已付款", value: "paid" }, { label: "已取消", value: "cancelled" }] },
      { name: "fulfillment_mode", label: "订单类型", options: [{ label: "到店核销", value: "local" }, { label: "送货上门", value: "home_delivery" }, { label: "历史订单", value: "legacy" }] },
      { name: "product_type", label: "商品形态", options: [{ label: "实物", value: "physical" }, { label: "虚拟", value: "virtual" }] },
    ]} columns={[
      { title: "订单号", dataIndex: "id", ellipsis: true },
      { title: "商家", render: (_, row) => row.merchant_name || "-" },
      { title: "状态", render: (_, row) => { const meta = formatOrderStatusTag(row.status, row.fulfillment_status, row.fulfillment_mode); return <Tag color={meta.color}>{meta.text}</Tag>; } },
      { title: "订单类型", render: (_, row) => { const meta = formatOrderTypeLabel(row.fulfillment_mode, row.product_type); return <Tag color={meta.color}>{meta.text}</Tag>; } },
      { title: "商品金额", render: (_, row) => `¥${row.items_amount}` },
      { title: "应付", render: (_, row) => `¥${row.total_amount}` },
      { title: "创建时间", render: (_, row) => formatTime(row.created_at) },
      {
        title: "操作",
        width: "1%",
        render: (_, row) => {
          const target = toStatusTarget(row);
          const canChange = canUpdateStatus && getAllowedStatusOptions(target).length > 0;
          return (
            <Space size="small">
              {canChange && (
                <Button type="primary" ghost size="small" icon={<EditOutlined />} onClick={() => setStatusTarget(target)}>
                  更改状态
                </Button>
              )}
              <Button size="small" icon={<EyeOutlined />} onClick={() => setDetail(row.id)}>
                查看详情
              </Button>
            </Space>
          );
        },
      },
    ]} />
    {detail && <OrderDetail id={detail} close={() => setDetail(undefined)} />}
    {statusTarget && (
      <OrderStatusModal
        target={statusTarget}
        close={() => setStatusTarget(undefined)}
        done={async () => {
          await client.invalidateQueries({ queryKey: ["commerce-orders"] });
          await client.invalidateQueries({ queryKey: ["commerce-order", statusTarget.id] });
          await client.invalidateQueries({ queryKey: ["commerce-fulfillment", statusTarget.id] });
        }}
      />
    )}
  </PageFrame>;
}

export default OrdersPage;
