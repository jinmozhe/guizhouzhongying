import type { ProductRead, SkuRead } from "@pinjie/api-client";
import {
  CheckCircleOutlined,
  DeleteOutlined,
  EditOutlined,
  MinusCircleOutlined,
  PlusOutlined,
  SearchOutlined,
  StarOutlined,
  StarFilled,
  TagsOutlined,
  UnorderedListOutlined,
} from "@ant-design/icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Drawer,
  Form,
  Image,
  Input,
  Select,
  Space,
  Spin,
  Table,
  Tag,
  Tooltip,
  Typography,
  App,
} from "antd";
import { useCallback, useMemo, useRef, useState } from "react";
import type { ColumnsType } from "antd/es/table";

import { PageFrame } from "@/components/PageFrame";
import { ResourceTable } from "@/components/ResourceTable";
import { StandardConfirmModal } from "@/components/StandardConfirmModal";
import { canAccess, useCurrentAdmin } from "@/features/auth";
import { commerceApi } from "@/lib/api/commerce";
import { errorMessage } from "@/lib/api/http";
import { useLockedMutation } from "@/lib/useLockedMutation";
import { history } from "@umijs/max";
import { InventoryPanel } from "./InventoryPanel";
import { ProductSpecificationsPanel } from "./ProductSpecificationsPanel";
import { ProductRecommendationCell } from "./ProductRecommendationCell";

function formatProductPrice(skus: SkuRead[]): { text: string; muted: boolean } {
  const currentSkus = skus.filter((sku) => sku.archived_at === null);
  if (!currentSkus.length) return { text: "-", muted: true };
  const activeSkus = currentSkus.filter((sku) => sku.is_active);
  const targets = activeSkus.length ? activeSkus : currentSkus;
  const values = targets
    .map((sku) => Number(sku.price))
    .filter((value) => Number.isFinite(value));
  if (!values.length) return { text: "-", muted: true };
  const min = Math.min(...values);
  const max = Math.max(...values);
  const text = min === max ? `¥${min.toFixed(2)}` : `¥${min.toFixed(2)} ~ ¥${max.toFixed(2)}`;
  return { text, muted: activeSkus.length === 0 };
}

export function ProductsPage() {
  const { message } = App.useApp();
  const admin = useCurrentAdmin();
  const client = useQueryClient();
  const [filterForm] = Form.useForm();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<string>();
  const [statusFilter, setStatusFilter] = useState<ProductRead["status"]>();
  const [recommendedFilter, setRecommendedFilter] = useState<boolean>();
  const [recommendationLocks, setRecommendationLocks] = useState<Set<string>>(new Set());
  const recommendationLocksRef = useRef(new Set<string>());
  const lockRecommendation = useCallback((id: string, locked: boolean) => {
    if (locked) recommendationLocksRef.current.add(id);
    else recommendationLocksRef.current.delete(id);
    setRecommendationLocks(new Set(recommendationLocksRef.current));
  }, []);
  const [selected, setSelected] = useState<ProductRead[]>([]);
  const [inspectProduct, setInspectProduct] = useState<ProductRead | null>(null);
  const [inventorySku, setInventorySku] = useState<SkuRead | null>(null);
  const [specificationProductId, setSpecificationProductId] = useState<string>();
  const [deleteTarget, setDeleteTarget] = useState<ProductRead | null>(null);
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);

  const allowed = canAccess(admin, "products:read");
  const canReadCategories = canAccess(admin, "product-categories:read");
  const canCreate = canAccess(admin, "products:create");
  const canUpdate = canAccess(admin, "products:update");
  const canDelete = canAccess(admin, "products:delete");

  const query = useQuery({
    queryKey: ["commerce-products", page, search, categoryFilter, statusFilter, recommendedFilter],
    queryFn: () =>
      commerceApi.products({
        page,
        search: search || undefined,
        category_id: categoryFilter,
        status: statusFilter,
        is_home_recommended: recommendedFilter,
      }),
    enabled: allowed,
  });

  const categoriesQuery = useQuery({
    queryKey: ["commerce-categories-map"],
    queryFn: commerceApi.categories,
    enabled: allowed && canReadCategories,
  });

  const deleteCheckQuery = useQuery({
    queryKey: ["commerce-product-delete-check", deleteTarget?.id],
    queryFn: () => commerceApi.productDeleteCheck(deleteTarget!.id),
    enabled: Boolean(deleteTarget?.id) && canDelete,
    gcTime: 0,
    staleTime: 0,
  });

  const categoryMap = useMemo(
    () => new Map((categoriesQuery.data ?? []).map((cat) => [cat.id, cat.name])),
    [categoriesQuery.data],
  );
  const topCategoryOptions = useMemo(
    () => [
      { label: "全部分类", value: "" },
      ...(categoriesQuery.data ?? [])
        .filter((cat) => !cat.parent_id)
        .map((cat) => ({
          label: cat.is_active ? cat.name : `${cat.name}（已停用）`,
          value: cat.id,
        })),
    ],
    [categoriesQuery.data],
  );

  const refresh = async () => {
    await client.invalidateQueries({ queryKey: ["commerce-products"] });
  };

  const batchStatusMutation = useLockedMutation({
    mutationFn: (targetStatus: "on_sale" | "off_sale") =>
      commerceApi.productsStatus({
        targets: selected.map(({ id, revision }) => ({ id, revision })),
        status: targetStatus,
      }),
    onSuccess: async () => {
      message.success("批量状态已更新");
      setSelected([]);
      await refresh();
    },
    onError: (error) => message.error(errorMessage(error)),
  });

  const singleStatus = useLockedMutation({
    mutationFn: ({ product, status }: { product: ProductRead; status: "on_sale" | "off_sale" }) =>
      commerceApi.productStatus(product.id, { status, revision: product.revision }),
    onSuccess: async () => {
      message.success("商品状态已更新");
      setSelected([]);
      await refresh();
    },
    onError: (error) => message.error(errorMessage(error)),
  });

  const batchRecommendations = useLockedMutation({
    mutationFn: (is_home_recommended: boolean) =>
      commerceApi.productsRecommendations({
        targets: selected.map(({ id, revision }) => ({ id, revision })),
        is_home_recommended,
      }),
    onSuccess: async () => {
      message.success("批量推荐状态已更新");
      setSelected([]);
      await refresh();
    },
    onError: (error) => message.error(errorMessage(error)),
  });
  const deleteSingleMutation = useLockedMutation({
    mutationFn: (product: ProductRead) => commerceApi.deleteProduct(product.id),
    onSuccess: async (_, product) => {
      message.success(`已安全删除商品「${product.name}」`);
      setDeleteTarget(null);
      setSelected((prev) => prev.filter((item) => item.id !== product.id));
      await refresh();
    },
  });
  const deleteBatchMutation = useLockedMutation({
    mutationFn: (targets: ProductRead[]) =>
      commerceApi.deleteProductsBatch({
        targets: targets.map(({ id, revision }) => ({ id, revision })),
      }),
    onSuccess: async (result) => {
      message.success(`已批量安全删除 ${result.completed_count} 件商品`);
      setBatchDeleteOpen(false);
      setSelected([]);
      await refresh();
    },
  });
  const writing =
    batchStatusMutation.isPending ||
    singleStatus.isPending ||
    batchRecommendations.isPending ||
    deleteSingleMutation.isPending ||
    deleteBatchMutation.isPending;
  const selectionLocked = writing || recommendationLocks.size > 0 || Boolean(specificationProductId);
  const recommendationSaved = async () => {
    setSelected([]);
    await refresh();
  };

  return (
    <PageFrame
      title="商品管理"
      description="管理商品资料、上下架与首页推荐。推荐商品仅在上架且分类链启用时展示；下架保留推荐配置，恢复后继续展示。"
    >
      {!allowed ? (
        <Alert type="warning" title="无权查看商品管理" />
      ) : (
        <Space orientation="vertical" size="large" style={{ width: "100%" }}>
          <Card size="small">
            <Form
              form={filterForm}
              layout="inline"
              disabled={selectionLocked}
              onFinish={(values: {
                search?: string;
                category_id?: string;
                status?: ProductRead["status"];
                recommended?: "" | "yes" | "no";
              }) => {
                setSearch(values.search?.trim() || "");
                setCategoryFilter(values.category_id || undefined);
                setStatusFilter(values.status || undefined);
                setRecommendedFilter(values.recommended === "yes" ? true : values.recommended === "no" ? false : undefined);
                setPage(1);
                setSelected([]);
              }}
            >
              <Form.Item name="search">
                <Input
                  placeholder="搜索商品名称或 SKU 编码"
                  allowClear
                  style={{ width: 220 }}
                  prefix={<SearchOutlined />}
                />
              </Form.Item>
              {canReadCategories && (
                <Form.Item name="category_id" initialValue="">
                  <Select
                    aria-label="商品分类筛选"
                    showSearch
                    optionFilterProp="label"
                    popupMatchSelectWidth={false}
                    loading={categoriesQuery.isLoading}
                    options={topCategoryOptions}
                    style={{ minWidth: 102 }}
                  />
                </Form.Item>
              )}
              <Form.Item name="status" initialValue="">
                <Select
                  popupMatchSelectWidth={false}
                  style={{ minWidth: 102 }}
                  options={[
                    { label: "全部状态", value: "" },
                    { label: "在售中", value: "on_sale" },
                    { label: "已下架", value: "off_sale" },
                    { label: "草稿中", value: "draft" },
                  ]}
                />
              </Form.Item>
              <Form.Item name="recommended" initialValue="">
                <Select
                  aria-label="首页推荐筛选"
                  popupMatchSelectWidth={false}
                  style={{ minWidth: 102 }}
                  options={[
                    { label: "推荐状态", value: "" },
                    { label: "已推荐", value: "yes" },
                    { label: "未推荐", value: "no" },
                  ]}
                />
              </Form.Item>
              <Form.Item>
                <Space size={8}>
                  <Button type="primary" htmlType="submit">
                    查询
                  </Button>
                  <Button
                    onClick={() => {
                      filterForm.resetFields();
                      setSearch("");
                      setCategoryFilter(undefined);
                      setStatusFilter(undefined);
                      setRecommendedFilter(undefined);
                      setPage(1);
                      setSelected([]);
                    }}
                  >
                    重置
                  </Button>
                </Space>
              </Form.Item>
            </Form>
          </Card>

          {categoriesQuery.error && <Alert type="error" title="商品分类加载失败" description={categoriesQuery.error.message} action={<Button onClick={() => void categoriesQuery.refetch()}>重试</Button>} />}
          <ResourceTable
            title="商品列表"
            rows={query.data?.items ?? []}
            loading={query.isLoading}
            fetching={query.isFetching}
            error={query.error}
            retry={() => { if (!selectionLocked) void query.refetch(); }}
            page={page}
            total={query.data?.total}
            onPage={(next) => { if (!selectionLocked) { setSelected([]); setPage(next); } }}
            selection={
              canUpdate || canDelete
                ? {
                    keys: selected.map((row) => row.id),
                    onChange: (_, rows) => setSelected(rows),
                    disabled: selectionLocked,
                  }
                : undefined
            }
            toolbar={[
              (canUpdate || canDelete) && (
                <Space key="batch" wrap>
                  {canUpdate && (
                    <>
                      <Button
                        icon={<CheckCircleOutlined />}
                        disabled={!selected.length || selectionLocked}
                        onClick={() => { if (!recommendationLocksRef.current.size) batchStatusMutation.mutate("on_sale"); }}
                      >
                        批量上架
                      </Button>
                      <Button
                        icon={<MinusCircleOutlined />}
                        disabled={!selected.length || selectionLocked}
                        onClick={() => { if (!recommendationLocksRef.current.size) batchStatusMutation.mutate("off_sale"); }}
                      >
                        批量下架
                      </Button>
                      <Button icon={<StarFilled />} disabled={!selected.length || selectionLocked}
                        loading={batchRecommendations.isPending && batchRecommendations.variables === true}
                        onClick={() => { if (!recommendationLocksRef.current.size) batchRecommendations.mutate(true); }}
                      >批量推荐</Button>
                      <Button icon={<StarOutlined />} disabled={!selected.length || selectionLocked}
                        loading={batchRecommendations.isPending && batchRecommendations.variables === false}
                        onClick={() => { if (!recommendationLocksRef.current.size) batchRecommendations.mutate(false); }}
                      >批量取消推荐</Button>
                    </>
                  )}
                  {canDelete && (
                    <Button
                      danger
                      icon={<DeleteOutlined />}
                      disabled={!selected.length || selectionLocked}
                      onClick={() => setBatchDeleteOpen(true)}
                    >
                      批量删除
                    </Button>
                  )}
                </Space>
              ),
              canCreate && (
                <Button
                  key="new"
                  type="primary"
                  icon={<PlusOutlined />}
                  onClick={() => history.push("/catalog/products/create")}
                >
                  新建商品
                </Button>
              ),
            ]}
            columns={[
              {
                title: "主图",
                key: "cover",
                width: 72,
                align: "center",
                render: (_, row) => {
                  const thumbSrc = row.cover_thumb_url || row.cover_url;
                  if (!thumbSrc) {
                    return <Typography.Text type="secondary" style={{ fontSize: 12 }}>无图</Typography.Text>;
                  }
                  return (
                    <Image
                      src={thumbSrc}
                      alt={row.name}
                      width={40}
                      height={40}
                      preview={row.cover_url ? { src: row.cover_url } : undefined}
                      style={{ objectFit: "cover", borderRadius: 4, display: "block", margin: "0 auto" }}
                    />
                  );
                },
              },
              {
                title: "商品名称",
                dataIndex: "name",
                ellipsis: true,
              },
              {
                title: "价格",
                key: "price",
                render: (_, row) => {
                  const { text, muted } = formatProductPrice(row.skus ?? []);
                  return (
                    <Typography.Text type={muted ? "secondary" : undefined}>
                      {text}
                    </Typography.Text>
                  );
                },
              },
              {
                title: "所属分类",
                dataIndex: "category_id",
                render: (id: unknown) => (typeof id === "string" ? categoryMap.get(id) ?? id : "-"),
              },
              {
                title: "商家",
                dataIndex: "merchant_name",
                ellipsis: true,
                render: (_, row) =>
                  row.merchant_name ? (
                    row.merchant_name
                  ) : row.merchant_id ? (
                    row.merchant_id
                  ) : (
                    <Tag color="default">未绑定</Tag>
                  ),
              },
              {
                title: "状态",
                dataIndex: "status",
                render: (v) => {
                  if (v === "on_sale") return <Tag color="success">在售中</Tag>;
                  if (v === "off_sale") return <Tag color="default">已下架</Tag>;
                  return <Tag color="warning">草稿</Tag>;
                },
              },
              {
                title: "首页推荐 / 排序",
                render: (_, row) => <ProductRecommendationCell
                  product={row}
                  canUpdate={canUpdate}
                  disabled={writing || specificationProductId === row.id}
                  lock={lockRecommendation}
                  done={recommendationSaved}
                />,
              },
              {
                title: "SKU 货品",
                render: (_, row) => (
                  <Button
                    size="small"
                    icon={<UnorderedListOutlined />}
                    onClick={() => setInspectProduct(row)}
                  >
                    {row.skus.length} 款变体
                  </Button>
                ),
              },
              {
                title: "版本",
                dataIndex: "revision",
                render: (v) => `v${v}`,
              },
              {
                title: "操作",
                width: "1%",
                render: (_, row) => (
                  <Space>
                    {canUpdate && (
                      <Button
                        icon={<EditOutlined />}
                        disabled={writing || recommendationLocks.has(row.id)}
                        onClick={() =>
                          history.push(`/catalog/products/${row.id}/edit`)
                        }
                      >
                        编辑
                      </Button>
                    )}
                    {canUpdate && (
                      <Button
                        icon={<TagsOutlined />}
                        disabled={writing || recommendationLocks.has(row.id)}
                        onClick={() => setSpecificationProductId(row.id)}
                      >
                        规格维护
                      </Button>
                    )}
                    {canUpdate && row.status === "off_sale" && (
                      <Button
                        type="link"
                        size="small"
                        disabled={writing || recommendationLocks.has(row.id) || specificationProductId === row.id}
                        onClick={() => singleStatus.mutate({ product: row, status: "on_sale" })}
                      >
                        上架
                      </Button>
                    )}
                    {canUpdate && row.status === "on_sale" && (
                      <Button
                        type="link"
                        size="small"
                        danger
                        disabled={writing || recommendationLocks.has(row.id) || specificationProductId === row.id}
                        onClick={() => singleStatus.mutate({ product: row, status: "off_sale" })}
                      >
                        下架
                      </Button>
                    )}
                    {canDelete && (
                      <Tooltip title={row.status === "on_sale" ? "在售商品请先下架后再删除" : "删除前将自动预检订单与关联引用"}>
                        <span>
                          <Button
                            type="link"
                            size="small"
                            danger
                            icon={<DeleteOutlined />}
                            disabled={
                              row.status === "on_sale" ||
                              writing ||
                              recommendationLocks.has(row.id) ||
                              specificationProductId === row.id
                            }
                            onClick={() => setDeleteTarget(row)}
                          >
                            删除
                          </Button>
                        </span>
                      </Tooltip>
                    )}
                  </Space>
                ),
              },
            ]}
          />
        </Space>
      )}

      {inspectProduct && (
        <Drawer
          title={`【${inspectProduct.name}】货品变体列表`}
          open
          size={760}
          onClose={() => setInspectProduct(null)}
        >
          <Table
            size="small"
            pagination={false}
            rowKey="id"
            scroll={{ x: "max-content" }}
            dataSource={inspectProduct.skus}
            columns={([
              { title: "SKU 编码", dataIndex: "code" },
              {
                title: "售价",
                dataIndex: "price",
                render: (v: string | number) => `￥${v}`,
              },
              {
                title: "划线原价",
                dataIndex: "market_price",
                render: (v: string | number | null) => (v ? `￥${v}` : "-"),
              },
              {
                title: "状态",
                render: (_, row: SkuRead) => (
                  <Tag color={row.is_active ? "success" : "default"}>
                    {row.is_active ? "正常" : "已停用"}
                  </Tag>
                ),
              },
              {
                title: "操作",
                width: "1%",
                render: (_, row: SkuRead) => (
                  <Button
                    size="small"
                    disabled={!canAccess(admin, "inventory:read")}
                    onClick={() => setInventorySku(row)}
                  >
                    库存详情 / 盘点
                  </Button>
                ),
              },
            ] as ColumnsType<SkuRead>).map((col) => ({
              ...col,
              onHeaderCell: () => ({ style: { whiteSpace: "nowrap" } }),
              onCell: () => ({ style: { whiteSpace: "nowrap" } }),
            }))}
          />
        </Drawer>
      )}

      {specificationProductId && (
        <ProductSpecificationsPanel
          productId={specificationProductId}
          canUpdate={canUpdate}
          close={() => setSpecificationProductId(undefined)}
          done={refresh}
        />
      )}

      {inventorySku && (
        <InventoryPanel
          sku={inventorySku}
          close={() => setInventorySku(null)}
        />
      )}

      <StandardConfirmModal
        open={Boolean(deleteTarget)}
        title="确认删除商品"
        description={
          deleteTarget
            ? `即将永久删除商品「${deleteTarget.name}」及其附属规格与初始库存数据（素材库原图保留）。删除后不可恢复，系统将先完成关联预检。`
            : ""
        }
        loading={deleteSingleMutation.isPending}
        confirmDisabled={
          deleteCheckQuery.isFetching ||
          deleteCheckQuery.isError ||
          !deleteCheckQuery.data?.deletable
        }
        onCancel={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return;
          await deleteSingleMutation.mutateAsync(deleteTarget);
        }}
      >
        {deleteCheckQuery.isFetching ? (
          <div style={{ padding: "12px 0", textAlign: "center" }}>
            <Spin description="正在预检订单、库存预占及外部引用..." />
          </div>
        ) : deleteCheckQuery.isError ? (
          <Alert
            showIcon
            type="error"
            title="删除前预检失败"
            description={errorMessage(deleteCheckQuery.error)}
            action={
              <Button size="small" onClick={() => void deleteCheckQuery.refetch()}>
                重试预检
              </Button>
            }
          />
        ) : deleteCheckQuery.data && !deleteCheckQuery.data.deletable ? (
          <Alert
            showIcon
            type="error"
            title="该商品暂不可删除（建议保持下架处理）"
            description={
              <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                {deleteCheckQuery.data.blockers.map((blocker) => (
                  <li key={blocker.code}>{blocker.message}</li>
                ))}
              </ul>
            }
          />
        ) : deleteCheckQuery.data ? (
          <Alert
            showIcon
            type="success"
            title="预检通过：未发现订单、库存预占及外部规则引用"
            description={
              <Typography.Text style={{ fontSize: 13 }}>
                确认后将同步清理：{deleteCheckQuery.data.cleanup_summary.sku_count} 款 SKU、
                {deleteCheckQuery.data.cleanup_summary.spec_attribute_count} 项规格属性、
                {deleteCheckQuery.data.cleanup_summary.spec_value_count} 个规格值、
                {deleteCheckQuery.data.cleanup_summary.image_binding_count} 条图片绑定（原图保留在素材库）、
                {deleteCheckQuery.data.cleanup_summary.inventory_account_count} 个库存账户
                {deleteCheckQuery.data.cleanup_summary.inventory_movement_count > 0
                  ? `及 ${deleteCheckQuery.data.cleanup_summary.inventory_movement_count} 条未交易人工或归档库存记录`
                  : ""}。
              </Typography.Text>
            }
          />
        ) : null}
      </StandardConfirmModal>

      <StandardConfirmModal
        open={batchDeleteOpen}
        title="确认批量删除商品"
        description={`确定永久删除已选中的 ${selected.length} 件商品及其附属规格、SKU、图片绑定（素材库原图保留）与未交易人工库存记录吗？仅允许删除未上架、无交易且无外部引用的商品；若任一件不符合条件，本批删除将全部取消并提示原因。`}
        loading={deleteBatchMutation.isPending}
        onCancel={() => setBatchDeleteOpen(false)}
        onConfirm={async () => {
          if (!selected.length) return;
          await deleteBatchMutation.mutateAsync(selected);
        }}
      />
    </PageFrame>
  );
}

export default ProductsPage;
