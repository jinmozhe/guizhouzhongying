import type { AddressUpdate, AdminAddressCreate, AdminAddressRead } from "@pinjie/api-client";
import { DeleteOutlined, EditOutlined, PlusOutlined, SearchOutlined } from "@ant-design/icons";
import type { ProColumns } from "@ant-design/pro-components";
import { history } from "@umijs/max";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { areaList } from "@vant/area-data";
import {
  Alert,
  App,
  Button,
  Cascader,
  Col,
  Descriptions,
  Flex,
  Form,
  Input,
  Modal,
  Row,
  Select,
  Space,
  Switch,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import type { Key } from "react";
import { useMemo, useState } from "react";

import { PageFrame, formatTime } from "@/components/PageFrame";
import { ResourceTable } from "@/components/ResourceTable";
import { StandardConfirmModal } from "@/components/StandardConfirmModal";
import { canAccess, useCurrentAdmin } from "@/features/auth";
import { adminApi } from "@/lib/api/admin";
import { commerceApi } from "@/lib/api/commerce";
import { errorMessage } from "@/lib/api/http";
import { formatPhoneForDisplay } from "@/lib/phone";
import { useLockedMutation } from "@/lib/useLockedMutation";
import { formatUserPrimaryName } from "@/lib/user-display";

type DefaultFilter = "all" | "default" | "non_default";

type RegionOption = {
  value: string;
  label: string;
  children?: RegionOption[];
};

type AddressFormValues = {
  user_id?: string;
  receiver_name: string;
  mobile: string;
  region: [string, string, string];
  street_address: string;
  is_default: boolean;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function readUserIdFromSearch(search: string): string | undefined {
  const raw = new URLSearchParams(search).get("user_id")?.trim() ?? "";
  return UUID_PATTERN.test(raw) ? raw : undefined;
}

// 与小程序端共用同一套 6 位国标省市区行政区划数据，构建 Ant Design Cascader 三级联动选项树。
function buildRegionOptions(): RegionOption[] {
  const countiesByCity = new Map<string, RegionOption[]>();
  for (const [code, label] of Object.entries(areaList.county_list)) {
    const cityPrefix = code.slice(0, 4);
    const list = countiesByCity.get(cityPrefix);
    if (list) {
      list.push({ value: code, label });
    } else {
      countiesByCity.set(cityPrefix, [{ value: code, label }]);
    }
  }

  const citiesByProvince = new Map<string, RegionOption[]>();
  for (const [code, label] of Object.entries(areaList.city_list)) {
    const provincePrefix = code.slice(0, 2);
    const cityNode: RegionOption = {
      value: code,
      label,
      children: countiesByCity.get(code.slice(0, 4)) ?? [],
    };
    const list = citiesByProvince.get(provincePrefix);
    if (list) {
      list.push(cityNode);
    } else {
      citiesByProvince.set(provincePrefix, [cityNode]);
    }
  }

  return Object.entries(areaList.province_list).map(([code, label]) => ({
    value: code,
    label,
    children: citiesByProvince.get(code.slice(0, 2)) ?? [],
  }));
}

const REGION_OPTIONS = buildRegionOptions();

function resolveRegionFields(
  region: [string, string, string],
  fallback?: AdminAddressRead | null,
): {
  province_code: string;
  province: string;
  city_code: string;
  city: string;
  district_code: string;
  district: string;
} {
  const [provinceCode, cityCode, districtCode] = region;
  const province =
    areaList.province_list[provinceCode] ??
    (fallback?.province_code === provinceCode ? fallback.province : "");
  const city =
    areaList.city_list[cityCode] ??
    (fallback?.city_code === cityCode ? fallback.city : "");
  const district =
    areaList.county_list[districtCode] ??
    (fallback?.district_code === districtCode ? fallback.district : "");
  if (!province || !city || !district) {
    throw new Error("请选择完整的省、市、区县");
  }
  return {
    province_code: provinceCode,
    province,
    city_code: cityCode,
    city,
    district_code: districtCode,
    district,
  };
}

export function UserAddressesPage() {
  const { message } = App.useApp();
  const current = useCurrentAdmin();
  const queryClient = useQueryClient();
  const [urlUserId, setUrlUserId] = useState<string | undefined>(() =>
    readUserIdFromSearch(history.location.search),
  );

  const canUpdate = canAccess(current, "users:update");
  const [page, setPage] = useState(1);
  const [searchDraft, setSearchDraft] = useState("");
  const [search, setSearch] = useState("");
  const [defaultFilter, setDefaultFilter] = useState<DefaultFilter>("all");
  const [selectedRowKeys, setSelectedRowKeys] = useState<Key[]>([]);
  const [selectedRows, setSelectedRows] = useState<AdminAddressRead[]>([]);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<AdminAddressRead | null>(null);
  const [userSearchText, setUserSearchText] = useState("");
  const [form] = Form.useForm<AddressFormValues>();

  const [deleteTargets, setDeleteTargets] = useState<AdminAddressRead[] | null>(null);

  const isDefaultParam =
    defaultFilter === "default" ? true : defaultFilter === "non_default" ? false : undefined;

  const addressesQuery = useQuery({
    queryKey: ["admin-user-addresses", page, urlUserId, search, defaultFilter],
    queryFn: () =>
      commerceApi.userAddresses({
        page,
        page_size: 20,
        user_id: urlUserId,
        search: search || undefined,
        is_default: isDefaultParam,
      }),
  });

  const userOptionsQuery = useQuery({
    queryKey: ["admin-user-address-user-options", userSearchText],
    enabled: modalOpen && !editing,
    queryFn: () =>
      adminApi.users({
        page: 1,
        search: userSearchText.trim() || undefined,
        lifecycle: "active",
      }),
  });

  const userSelectOptions = useMemo(() => {
    const items = userOptionsQuery.data?.items ?? [];
    return items.map((user) => {
      const phone = formatPhoneForDisplay(user.phone_e164);
      const primary = formatUserPrimaryName(user);
      return {
        value: user.id,
        label: phone ? `${primary} (${phone})` : `${primary} (${user.username})`,
      };
    });
  }, [userOptionsQuery.data?.items]);

  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: ["admin-user-addresses"] });
  };

  const clearSelection = () => {
    setSelectedRowKeys([]);
    setSelectedRows([]);
  };

  const saveMutation = useMutation({
    mutationFn: async (values: AddressFormValues) => {
      const regionFields = resolveRegionFields(values.region, editing);
      const common = {
        ...regionFields,
        receiver_name: values.receiver_name.trim(),
        mobile: values.mobile.trim(),
        street_address: values.street_address.trim(),
        is_default: Boolean(values.is_default),
      };
      if (editing) {
        const payload: AddressUpdate = { ...common, revision: editing.revision };
        return commerceApi.updateUserAddress(editing.id, payload);
      }
      if (!values.user_id) {
        throw new Error("请选择所属用户");
      }
      const payload: AdminAddressCreate = { ...common, user_id: values.user_id };
      return commerceApi.createUserAddress(payload);
    },
    onSuccess: async () => {
      message.success(editing ? "收货地址已更新" : "收货地址已新增");
      setModalOpen(false);
      setEditing(null);
      form.resetFields();
      await invalidate();
    },
  });

  const deleteMutation = useLockedMutation({
    mutationFn: async (targets: AdminAddressRead[]) => {
      const first = targets[0];
      if (targets.length === 1 && first) {
        await commerceApi.deleteUserAddress(first.id, first.revision);
        return 1;
      }
      const result = await commerceApi.deleteUserAddressesBatch({
        targets: targets.map((item) => ({ id: item.id, revision: item.revision })),
      });
      return result.completed_count;
    },
    onSuccess: async (count) => {
      message.success(`已删除 ${count} 条收货地址`);
      setDeleteTargets(null);
      clearSelection();
      await invalidate();
    },
  });

  const openCreateModal = () => {
    saveMutation.reset();
    setEditing(null);
    setUserSearchText("");
    form.resetFields();
    form.setFieldsValue({
      user_id: urlUserId,
      is_default: true,
    });
    setModalOpen(true);
  };

  const openEditModal = (row: AdminAddressRead) => {
    saveMutation.reset();
    setEditing(row);
    form.setFieldsValue({
      user_id: row.user_id,
      receiver_name: row.receiver_name,
      mobile: row.mobile,
      region: [row.province_code, row.city_code, row.district_code],
      street_address: row.street_address,
      is_default: Boolean(row.is_default),
    });
    setModalOpen(true);
  };

  const columns: ProColumns<AdminAddressRead>[] = [
    {
      title: "所属用户",
      dataIndex: "username",
      render: (_, row) => {
        const display = formatUserPrimaryName({
          username: row.username,
          display_name: row.display_name,
        });
        const phone = formatPhoneForDisplay(row.user_phone_e164);
        return (
          <Space size={6}>
            <Typography.Text strong>{display}</Typography.Text>
            {phone ? (
              <Typography.Text type="secondary">{phone}</Typography.Text>
            ) : (
              <Typography.Text type="secondary">{row.username}</Typography.Text>
            )}
          </Space>
        );
      },
    },
    {
      title: "收货人",
      dataIndex: "receiver_name",
      render: (_, row) => (
        <Space size={6}>
          <Typography.Text>{row.receiver_name}</Typography.Text>
          {row.is_default && (
            <Tag color="blue" style={{ marginInlineEnd: 0 }}>
              默认
            </Tag>
          )}
        </Space>
      ),
    },
    {
      title: "联系电话",
      dataIndex: "mobile",
      render: (_, row) => <Typography.Text copyable>{row.mobile}</Typography.Text>,
    },
    {
      title: "所在地区",
      key: "region",
      render: (_, row) => (
        <Typography.Text>
          {row.province} / {row.city} / {row.district}
        </Typography.Text>
      ),
    },
    {
      title: "详细地址",
      dataIndex: "street_address",
      render: (_, row) => (
        <Tooltip title={row.street_address}>
          <Typography.Text
            style={{ display: "inline-block", maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis" }}
          >
            {row.street_address}
          </Typography.Text>
        </Tooltip>
      ),
    },
    {
      title: "更新时间",
      dataIndex: "updated_at",
      render: (_, row) => formatTime(row.updated_at),
    },
    ...(canUpdate
      ? [
          {
            title: "操作",
            key: "actions",
            width: "1%",
            render: (_: unknown, row: AdminAddressRead) => (
              <Space className="table-actions" size={[4, 0]} wrap={false}>
                <Button type="link" size="small" icon={<EditOutlined />} onClick={() => openEditModal(row)}>
                  编辑
                </Button>
                <Button
                  type="link"
                  size="small"
                  danger
                  icon={<DeleteOutlined />}
                  onClick={() => setDeleteTargets([row])}
                >
                  删除
                </Button>
              </Space>
            ),
          } satisfies ProColumns<AdminAddressRead>,
        ]
      : []),
  ];

  const handleSearch = () => {
    clearSelection();
    setPage(1);
    setSearch(searchDraft.trim());
  };

  const handleReset = () => {
    clearSelection();
    setPage(1);
    setSearchDraft("");
    setSearch("");
    setDefaultFilter("all");
    if (urlUserId) {
      setUrlUserId(undefined);
      history.replace("/membership/addresses");
    }
  };

  const deleteDescription = useMemo(() => {
    if (!deleteTargets || deleteTargets.length === 0) return "";
    const target = deleteTargets[0];
    if (deleteTargets.length === 1 && target) {
      return `将永久删除「${target.receiver_name}（${target.mobile}）」的收货地址（${target.province}${target.city}${target.district} ${target.street_address}）。删除后不可恢复；历史订单中的独立地址快照不受影响，若删除的是默认地址且该用户仍有其他地址，系统会自动顺延一条为默认地址。`;
    }
    return `将永久删除已选中的 ${deleteTargets.length} 条用户收货地址。删除后不可恢复；历史订单中的独立地址快照不受影响，若包含默认地址且对应用户仍有其他地址，系统会自动顺延默认地址。`;
  }, [deleteTargets]);

  return (
    <PageFrame title="收货地址" description="统一查看与维护用户收货地址，支持新增、编辑、单条删除与原子批量删除。">
      <Flex vertical gap={16}>
        {urlUserId && (
          <Alert
            showIcon
            type="info"
            title={`当前仅展示指定用户的收货地址（用户 ID：${urlUserId}）`}
            action={
              <Button
                size="small"
                onClick={() => {
                  clearSelection();
                  setPage(1);
                  setUrlUserId(undefined);
                  history.replace("/membership/addresses");
                }}
              >
                查看全部用户
              </Button>
            }
          />
        )}

        <Flex gap={12} wrap="wrap" align="center">
          <Input
            allowClear
            value={searchDraft}
            placeholder="搜索收货人、电话、地区、详细地址或用户"
            style={{ width: 320 }}
            prefix={<SearchOutlined />}
            onChange={(event) => {
              const next = event.target.value;
              setSearchDraft(next);
              if (!next) {
                clearSelection();
                setPage(1);
                setSearch("");
              }
            }}
            onPressEnter={handleSearch}
          />
          <Select<DefaultFilter>
            value={defaultFilter}
            style={{ width: 140 }}
            options={[
              { value: "all", label: "全部地址" },
              { value: "default", label: "仅看默认" },
              { value: "non_default", label: "仅看非默认" },
            ]}
            onChange={(value) => {
              clearSelection();
              setPage(1);
              setDefaultFilter(value);
            }}
          />
          <Button type="primary" onClick={handleSearch}>
            查询
          </Button>
          <Button onClick={handleReset}>重置</Button>
        </Flex>

        <ResourceTable<AdminAddressRead>
          title="收货地址列表"
          rows={addressesQuery.data?.items ?? []}
          columns={columns}
          loading={addressesQuery.isPending}
          fetching={addressesQuery.isFetching}
          error={addressesQuery.error}
          retry={() => addressesQuery.refetch()}
          page={page}
          total={addressesQuery.data?.total ?? 0}
          onPage={(nextPage) => {
            clearSelection();
            setPage(nextPage);
          }}
          selection={
            canUpdate
              ? {
                  keys: selectedRowKeys,
                  onChange: (keys, rows) => {
                    setSelectedRowKeys(keys);
                    setSelectedRows(rows);
                  },
                  disabled: deleteMutation.isPending,
                }
              : undefined
          }
          toolbar={
            canUpdate
              ? [
                  <Button
                    key="batch-delete"
                    danger
                    icon={<DeleteOutlined />}
                    disabled={selectedRows.length === 0 || deleteMutation.isPending}
                    onClick={() => setDeleteTargets(selectedRows)}
                  >
                    {selectedRows.length > 0 ? `批量删除 (${selectedRows.length})` : "批量删除"}
                  </Button>,
                  <Button key="create" type="primary" icon={<PlusOutlined />} onClick={openCreateModal}>
                    新增地址
                  </Button>,
                ]
              : undefined
          }
        />
      </Flex>

      <Modal
        open={modalOpen}
        title={editing ? "编辑收货地址" : "新增收货地址"}
        okText="保存"
        width={560}
        confirmLoading={saveMutation.isPending}
        closable={!saveMutation.isPending}
        keyboard={!saveMutation.isPending}
        mask={{ closable: !saveMutation.isPending }}
        cancelButtonProps={{ disabled: saveMutation.isPending }}
        onCancel={() => {
          if (saveMutation.isPending) return;
          setModalOpen(false);
          setEditing(null);
          saveMutation.reset();
        }}
        onOk={() => form.submit()}
      >
        {saveMutation.isError && (
          <Alert showIcon type="error" title={errorMessage(saveMutation.error)} style={{ marginBottom: 16 }} />
        )}
        {editing && (
          <Descriptions
            size="small"
            bordered
            column={1}
            style={{ marginBottom: 16 }}
            items={[
              {
                key: "owner",
                label: "所属用户",
                children: `${formatUserPrimaryName({ username: editing.username, display_name: editing.display_name })}${
                  formatPhoneForDisplay(editing.user_phone_e164)
                    ? ` (${formatPhoneForDisplay(editing.user_phone_e164)})`
                    : ` (${editing.username})`
                }`,
              },
            ]}
          />
        )}
        <Form<AddressFormValues>
          form={form}
          layout="vertical"
          onFinish={(values) => {
            saveMutation.mutate(values);
          }}
        >
          {!editing && (
            <Form.Item
              name="user_id"
              label="所属用户"
              rules={[{ required: true, message: "请选择所属用户" }]}
            >
              <Select
                showSearch
                filterOption={false}
                loading={userOptionsQuery.isFetching}
                placeholder="输入昵称、用户名或手机号搜索用户"
                options={userSelectOptions}
                onSearch={(value) => setUserSearchText(value)}
              />
            </Form.Item>
          )}

          <Row gutter={12}>
            <Col span={12}>
              <Form.Item
                name="receiver_name"
                label="收货人"
                rules={[
                  { required: true, whitespace: true, message: "请输入收货人姓名" },
                  { max: 100, message: "最多 100 个字符" },
                ]}
              >
                <Input placeholder="请输入收货人姓名" maxLength={100} />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item
                name="mobile"
                label="联系电话"
                rules={[
                  { required: true, whitespace: true, message: "请输入联系电话" },
                  { pattern: /^\+?[0-9]{6,20}$/, message: "请输入 6 至 20 位数字手机号或电话" },
                ]}
              >
                <Input placeholder="例如 13800138000" maxLength={21} />
              </Form.Item>
            </Col>
          </Row>

          <Form.Item
            name="region"
            label="所在地区"
            rules={[
              {
                required: true,
                validator: async (_, value: unknown) => {
                  if (!Array.isArray(value) || value.length !== 3 || value.some((item) => typeof item !== "string" || !item)) {
                    throw new Error("请选择完整的省、市、区县");
                  }
                },
              },
            ]}
          >
            <Cascader
              options={REGION_OPTIONS}
              placeholder="请选择省 / 市 / 区县（支持输入关键词搜索）"
              expandTrigger="hover"
              showSearch={{
                filter: (inputValue, path) =>
                  path.some((option) => String(option.label ?? "").includes(inputValue.trim())),
              }}
              displayRender={(labels) => labels.join(" / ")}
            />
          </Form.Item>

          <Form.Item
            name="street_address"
            label="详细地址"
            rules={[
              { required: true, whitespace: true, message: "请输入详细地址" },
              { max: 300, message: "最多 300 个字符" },
            ]}
          >
            <Input placeholder="街道、小区、楼栋及门牌号" maxLength={300} />
          </Form.Item>

          <Form.Item name="is_default" label="设为默认地址" valuePropName="checked" style={{ marginBottom: 0 }}>
            <Switch />
          </Form.Item>
        </Form>
      </Modal>

      <StandardConfirmModal
        open={Boolean(deleteTargets && deleteTargets.length > 0)}
        title={
          deleteTargets && deleteTargets.length > 1
            ? `确认批量删除 ${deleteTargets.length} 条收货地址`
            : "确认删除收货地址"
        }
        description={deleteDescription}
        loading={deleteMutation.isPending}
        onCancel={() => setDeleteTargets(null)}
        onConfirm={async () => {
          if (!deleteTargets || deleteTargets.length === 0) return;
          await deleteMutation.mutateAsync(deleteTargets);
        }}
      />
    </PageFrame>
  );
}

export default UserAddressesPage;
