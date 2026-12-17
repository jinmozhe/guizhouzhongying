import type {
  AdminHomeDeliverySettingRead,
  AdminRegistrationSettingRead,
  AdminSiteSettingRead,
  SiteSettingPatchIn,
} from "@pinjie/api-client";
import {
  CloudUploadOutlined,
  DeleteOutlined,
  ReloadOutlined,
  SaveOutlined,
} from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Flex,
  Form,
  Image,
  Input,
  InputNumber,
  Result,
  Select,
  Space,
  Switch,
  Tabs,
  Typography,
  Upload,
  App,
} from "antd";
import { useEffect, useMemo, useState } from "react";

import { PageFrame, QueryState, formatTime } from "@/components/PageFrame";
import { StandardConfirmModal } from "@/components/StandardConfirmModal";
import { canAccess, useCurrentAdmin } from "@/features/auth";
import { adminApi } from "@/lib/api/admin";
import { ApiError, errorMessage } from "@/lib/api/http";
import { syncSiteProfileCache } from "@/lib/site-brand";

type SiteFormValues = Pick<SiteSettingPatchIn, "name" | "title" | "keywords" | "description" | "customer_service_phone">;
type RegistrationFormValues = { enabled: boolean };
type HomeDeliveryFormValues = { min_order_amount: string | number };

const SITE_QUERY_KEY = ["settings", "site"] as const;
const REGISTRATION_QUERY_KEY = ["settings", "registration"] as const;
const HOME_DELIVERY_QUERY_KEY = ["settings", "home-delivery"] as const;
const LOGO_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const SERVICE_PHONE_PATTERN = /^[0-9+\-\s()]{5,32}$/;

function isRevisionConflict(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 412 || error.code === "SETTINGS_REVISION_MISMATCH");
}

function SettingMeta({
  data,
}: {
  data:
    | Pick<AdminSiteSettingRead, "updated_at" | "updated_by">
    | Pick<AdminRegistrationSettingRead, "updated_at" | "updated_by">
    | Pick<AdminHomeDeliverySettingRead, "updated_at" | "updated_by">;
}) {
  return (
    <Typography.Text type="secondary" className="settings-meta">
      最近更新：{formatTime(data.updated_at)}
      {data.updated_by ? ` · ${data.updated_by.display_name ?? data.updated_by.id}` : ""}
    </Typography.Text>
  );
}

function RevisionConflict({ onReload }: { onReload: () => void }) {
  return (
    <Alert
      showIcon
      type="warning"
      title="设置已被其他管理员修改"
      description="当前表单内容已保留。加载最新配置会覆盖这些未提交内容。"
      action={<Button icon={<ReloadOutlined />} onClick={onReload}>加载最新配置</Button>}
    />
  );
}

function SiteSettingsTab({ canUpdate }: { canUpdate: boolean }) {
  const { message } = App.useApp();
  const [form] = Form.useForm<SiteFormValues>();
  const queryClient = useQueryClient();
  const [dirty, setDirty] = useState(false);
  const [hydratedRevision, setHydratedRevision] = useState<number>();
  const [removeLogoRevision, setRemoveLogoRevision] = useState<number | null>(null);
  const [conflict, setConflict] = useState(false);
  const query = useQuery({ queryKey: SITE_QUERY_KEY, queryFn: adminApi.siteSetting });

  const hydrate = (data: AdminSiteSettingRead) => {
    form.setFieldsValue({
      name: data.name,
      customer_service_phone: data.customer_service_phone ?? "",
      title: data.title,
      keywords: data.keywords,
      description: data.description,
    });
    setHydratedRevision(data.revision);
    setDirty(false);
    setConflict(false);
  };

  useEffect(() => {
    if (query.data && hydratedRevision === undefined) hydrate(query.data);
  }, [query.data, hydratedRevision]);

  const acceptSavedForm = (data: AdminSiteSettingRead) => {
    queryClient.setQueryData(SITE_QUERY_KEY, data);
    syncSiteProfileCache(queryClient, data);
    hydrate(data);
  };

  const save = useMutation({
    mutationFn: (values: SiteFormValues) => {
      if (hydratedRevision === undefined) throw new Error("站点设置尚未加载");
      const normalizedPhone =
        typeof values.customer_service_phone === "string"
          ? values.customer_service_phone.trim() || null
          : null;
      return adminApi.updateSiteSetting({
        ...values,
        customer_service_phone: normalizedPhone,
        revision: hydratedRevision,
      });
    },
    onSuccess: (data) => {
      acceptSavedForm(data);
      message.success("站点设置已保存");
    },
    onError: (error) => {
      if (isRevisionConflict(error)) setConflict(true);
      else message.error(errorMessage(error));
    },
  });

  const uploadLogo = useMutation({
    mutationFn: ({ file, revision }: { file: globalThis.File; revision: number }) =>
      adminApi.uploadSiteLogo(file, revision),
    onSuccess: (data, { revision }) => {
      queryClient.setQueryData(SITE_QUERY_KEY, data);
      syncSiteProfileCache(queryClient, data);
      // 只有同一基准上的 LOGO 写入可以推进文本草稿版本。
      setHydratedRevision((current) => current === revision ? data.revision : current);
      setConflict(false);
      message.success("站点 LOGO 已更新");
    },
    onError: (error) => {
      if (isRevisionConflict(error)) setConflict(true);
      else message.error(errorMessage(error));
    },
  });

  const deleteLogo = useMutation({
    mutationFn: (revision: number) => adminApi.deleteSiteLogo(revision),
    onSuccess: (data, revision) => {
      queryClient.setQueryData(SITE_QUERY_KEY, data);
      syncSiteProfileCache(queryClient, data);
      setHydratedRevision((current) => current === revision ? data.revision : current);
      setConflict(false);
      message.success("站点 LOGO 已移除");
    },
    onError: (error) => {
      if (isRevisionConflict(error)) setConflict(true);
    },
  });

  const loadLatest = async () => {
    const result = await query.refetch();
    if (result.isSuccess) hydrate(result.data);
  };

  const beforeUpload = (file: globalThis.File) => {
    if (!LOGO_TYPES.has(file.type)) {
      message.error("仅支持 PNG、JPEG 或 WebP 图片");
      return Upload.LIST_IGNORE;
    }
    if (file.size > 10 * 1024 * 1024) {
      message.error("站点 LOGO 原图不能超过 10 MB");
      return Upload.LIST_IGNORE;
    }
    if (!query.isSuccess || pending || conflict) return Upload.LIST_IGNORE;
    uploadLogo.mutate({ file, revision: query.data.revision });
    return Upload.LIST_IGNORE;
  };

  const pending = save.isPending || uploadLogo.isPending || deleteLogo.isPending || removeLogoRevision !== null;

  return (
    <>
      <QueryState
        loading={query.isLoading}
        error={query.error ? errorMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
      />
      {!query.isLoading && !query.error && query.data ? (
        <div className="settings-form-shell">
          {!canUpdate && <Alert showIcon type="info" title="当前账号只有查看权限，设置内容不可修改。" />}
          {conflict && <RevisionConflict onReload={() => void loadLatest()} />}
          <section className="settings-section" aria-labelledby="site-logo-heading">
            <div className="settings-section-heading">
              <Typography.Title id="site-logo-heading" level={4}>站点 LOGO</Typography.Title>
              <Typography.Paragraph type="secondary">支持 PNG、JPEG、WebP（原图最大 10 MB），系统将自动压缩优化为 ≤ 400px 的 WebP 图片。</Typography.Paragraph>
            </div>
            <Flex align="center" gap={20} wrap="wrap">
              <div className="site-logo-preview">
                {query.data.logo ? (
                  <Image src={query.data.logo.url} alt="当前站点 LOGO" preview={false} />
                ) : (
                  <Typography.Text type="secondary">未上传</Typography.Text>
                )}
              </div>
              <Space wrap>
                <Upload
                  accept="image/png,image/jpeg,image/webp"
                  beforeUpload={beforeUpload}
                  showUploadList={false}
                  disabled={!canUpdate || pending || conflict}
                >
                  <Button icon={<CloudUploadOutlined />} loading={uploadLogo.isPending} disabled={!canUpdate || pending || conflict}>
                    上传 LOGO
                  </Button>
                </Upload>
                {query.data.logo && (
                  <Button
                    danger
                    icon={<DeleteOutlined />}
                    loading={deleteLogo.isPending}
                    disabled={!canUpdate || pending || conflict}
                    onClick={() => setRemoveLogoRevision(query.data.revision)}
                  >
                    移除
                  </Button>
                )}
              </Space>
            </Flex>
          </section>
          <Form
            form={form}
            layout="vertical"
            className="settings-form"
            disabled={!canUpdate || pending}
            onFieldsChange={() => setDirty(true)}
            onFinish={(values) => save.mutate(values)}
          >
            <Form.Item
              label="站点名称"
              name="name"
              rules={[{ required: true, whitespace: true, message: "请输入站点名称" }, { max: 100 }]}
            >
              <Input showCount maxLength={100} placeholder="例如：贵州众赢" />
            </Form.Item>
            <Form.Item
              label="客服电话"
              name="customer_service_phone"
              extra="平台统一售后与客服联系电话（通常为手机号），用于小程序订单「售后服务」弹窗展示与一键拨号；留空表示暂未配置。"
              rules={[
                { max: 32, message: "客服电话最多 32 个字符" },
                {
                  validator: (_, value: string | null | undefined) => {
                    const trimmed = typeof value === "string" ? value.trim() : "";
                    if (!trimmed) return Promise.resolve();
                    const digitCount = (trimmed.match(/\d/g) ?? []).length;
                    if (!SERVICE_PHONE_PATTERN.test(trimmed) || digitCount < 5) {
                      return Promise.reject(new Error("请输入 5 至 32 位有效手机号或客服电话（仅支持数字、空格、+、- 和括号）"));
                    }
                    return Promise.resolve();
                  },
                },
              ]}
            >
              <Input allowClear showCount maxLength={32} placeholder="例如：13800138000 或 400-123-4567" />
            </Form.Item>
            <Form.Item
              label="站点标题"
              name="title"
              rules={[{ required: true, whitespace: true, message: "请输入站点标题" }, { max: 150 }]}
            >
              <Input showCount maxLength={150} placeholder="用于浏览器标题与搜索结果" />
            </Form.Item>
            <Form.Item
              label="站点关键词"
              name="keywords"
              extra="最多 20 项，每项最多 64 个字符。"
              rules={[{
                validator: (_, values: string[] | undefined) =>
                  values?.some((value) => value.trim().length > 64)
                    ? Promise.reject(new Error("每个关键词最多 64 个字符"))
                    : Promise.resolve(),
              }]}
            >
              <Select
                mode="tags"
                tokenSeparators={[",", "，"]}
                maxCount={20}
                maxTagTextLength={64}
                placeholder="输入关键词后按回车"
                options={[]}
              />
            </Form.Item>
            <Form.Item label="站点描述" name="description" rules={[{ max: 500 }]}>
              <Input.TextArea
                showCount
                maxLength={500}
                autoSize={{ minRows: 4, maxRows: 8 }}
                placeholder="概括站点提供的服务和内容"
              />
            </Form.Item>
            <Flex align="center" justify="space-between" gap={16} wrap="wrap">
              <SettingMeta data={query.data} />
              <Button
                type="primary"
                htmlType="submit"
                icon={<SaveOutlined />}
                loading={save.isPending}
                disabled={!canUpdate || pending || !dirty || conflict}
              >
                保存设置
              </Button>
            </Flex>
          </Form>
        </div>
      ) : null}
      <StandardConfirmModal
        open={removeLogoRevision !== null}
        title="确认移除站点 LOGO"
        description="确认后将立即移除当前站点 LOGO，Web 公共站点将不再展示该图片。如需恢复，需要重新上传。其他站点资料保持不变。"
        loading={deleteLogo.isPending}
        onCancel={() => setRemoveLogoRevision(null)}
        onConfirm={async () => {
          if (removeLogoRevision === null) throw new Error("请选择要移除的站点 LOGO");
          if (conflict) throw new Error("设置已变更，请取消后加载最新配置，再重新确认移除");
          await deleteLogo.mutateAsync(removeLogoRevision);
          setRemoveLogoRevision(null);
        }}
      />
    </>
  );
}

function RegistrationSettingsTab({ canUpdate, miniapp = false }: { canUpdate: boolean; miniapp?: boolean }) {
  const { message } = App.useApp();
  const [form] = Form.useForm<RegistrationFormValues>();
  const queryClient = useQueryClient();
  const [dirty, setDirty] = useState(false);
  const [hydratedRevision, setHydratedRevision] = useState<number>();
  const [conflict, setConflict] = useState(false);
  const queryKey = miniapp ? ["settings", "miniapp-registration"] as const : REGISTRATION_QUERY_KEY;
  const query = useQuery({ queryKey, queryFn: async () => miniapp ? adminApi.miniappRegistrationSetting() : adminApi.registrationSetting() });

  useEffect(() => {
    if (query.data && hydratedRevision === undefined) {
      form.setFieldsValue({ enabled: query.data.enabled });
      setHydratedRevision(query.data.revision);
    }
  }, [query.data, hydratedRevision, form]);

  const save = useMutation({
    mutationFn: async (values: RegistrationFormValues) => {
      if (hydratedRevision === undefined) throw new Error("注册设置尚未加载");
      const input = { revision: hydratedRevision, enabled: values.enabled };
      return miniapp ? adminApi.updateMiniappRegistrationSetting(input) : adminApi.updateRegistrationSetting(input);
    },
    onSuccess: (data) => {
      queryClient.setQueryData(queryKey, data);
      form.setFieldsValue({ enabled: data.enabled });
      setHydratedRevision(data.revision);
      setDirty(false);
      setConflict(false);
      message.success("注册设置已保存");
    },
    onError: (error) => {
      if (isRevisionConflict(error)) setConflict(true);
      else message.error(errorMessage(error));
    },
  });

  const loadLatest = async () => {
    const result = await query.refetch();
    if (result.isSuccess) {
      form.setFieldsValue({ enabled: result.data.enabled });
      setHydratedRevision(result.data.revision);
      setDirty(false);
      setConflict(false);
    }
  };

  return (
    <>
      <QueryState
        loading={query.isLoading}
        error={query.error ? errorMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
      />
      {!query.isLoading && !query.error && query.data ? (
        <div className="settings-form-shell">
          {!canUpdate && <Alert showIcon type="info" title="当前账号只有查看权限，注册开关不可修改。" />}
          {conflict && <RevisionConflict onReload={() => void loadLatest()} />}
          <Form
            form={form}
            layout="vertical"
            className="settings-form"
            disabled={!canUpdate || save.isPending}
            onFieldsChange={() => setDirty(true)}
            onFinish={(values) => save.mutate(values)}
          >
            <Form.Item label={miniapp ? "开放小程序首次建号" : "开放用户注册"} name="enabled" valuePropName="checked">
              <Switch checkedChildren="已开放" unCheckedChildren="已关闭" />
            </Form.Item>
            <Alert
              showIcon
              type="warning"
              title={miniapp ? "开放后，可信微信身份可首次创建独立商城账户。关闭仅阻止首次建号，已有身份仍可登录；服务端微信登录总开关和凭据需另行配置。" : "关闭后，Web 将隐藏注册入口并拒绝新的公开注册请求。Admin 创建用户不受影响。"}
            />
            <Flex align="center" justify="space-between" gap={16} wrap="wrap">
              {"updated_by" in query.data ? <SettingMeta data={query.data} /> : <Typography.Text type="secondary">版本 {query.data.revision} · {formatTime(query.data.updated_at)}</Typography.Text>}
              <Button
                type="primary"
                htmlType="submit"
                icon={<SaveOutlined />}
                loading={save.isPending}
                disabled={!canUpdate || !dirty || conflict}
              >
                保存设置
              </Button>
            </Flex>
          </Form>
        </div>
      ) : null}
    </>
  );
}

function HomeDeliverySettingsTab({ canUpdate }: { canUpdate: boolean }) {
  const { message } = App.useApp();
  const [form] = Form.useForm<HomeDeliveryFormValues>();
  const queryClient = useQueryClient();
  const [dirty, setDirty] = useState(false);
  const [hydratedRevision, setHydratedRevision] = useState<number>();
  const [conflict, setConflict] = useState(false);
  const query = useQuery({ queryKey: HOME_DELIVERY_QUERY_KEY, queryFn: adminApi.homeDeliverySetting });

  useEffect(() => {
    if (query.data && hydratedRevision === undefined) {
      form.setFieldsValue({ min_order_amount: query.data.min_order_amount });
      setHydratedRevision(query.data.revision);
    }
  }, [query.data, hydratedRevision, form]);

  const save = useMutation({
    mutationFn: async (values: HomeDeliveryFormValues) => {
      if (hydratedRevision === undefined) throw new Error("送货上门设置尚未加载");
      const raw = String(values.min_order_amount ?? "").trim();
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 999999999.99) {
        throw new Error("请输入 0.00 至 999999999.99 之间的合法金额");
      }
      return adminApi.updateHomeDeliverySetting({
        revision: hydratedRevision,
        min_order_amount: parsed.toFixed(2),
      });
    },
    onSuccess: (data) => {
      queryClient.setQueryData(HOME_DELIVERY_QUERY_KEY, data);
      form.setFieldsValue({ min_order_amount: data.min_order_amount });
      setHydratedRevision(data.revision);
      setDirty(false);
      setConflict(false);
      message.success("送货上门设置已保存");
    },
    onError: (error) => {
      if (isRevisionConflict(error)) setConflict(true);
      else message.error(errorMessage(error));
    },
  });

  const loadLatest = async () => {
    const result = await query.refetch();
    if (result.isSuccess) {
      form.setFieldsValue({ min_order_amount: result.data.min_order_amount });
      setHydratedRevision(result.data.revision);
      setDirty(false);
      setConflict(false);
    }
  };

  return (
    <>
      <QueryState
        loading={query.isLoading}
        error={query.error ? errorMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
      />
      {!query.isLoading && !query.error && query.data ? (
        <div className="settings-form-shell">
          {!canUpdate && <Alert showIcon type="info" title="当前账号只有查看权限，送货上门起送金额不可修改。" />}
          {conflict && <RevisionConflict onReload={() => void loadLatest()} />}
          <Form
            form={form}
            layout="vertical"
            className="settings-form"
            disabled={!canUpdate || save.isPending}
            onFieldsChange={() => setDirty(true)}
            onFinish={(values) => save.mutate(values)}
          >
            <Form.Item
              label="送货上门最低起送金额（元）"
              name="min_order_amount"
              extra="按订单积分抵扣前的商品总额判断是否达到门槛；设为 0.00 表示不限制最低金额。附近网点送货上门统一免运费。"
              rules={[
                { required: true, message: "请输入送货上门最低起送金额" },
                {
                  validator: (_, value: string | number | undefined) => {
                    const num = Number(value);
                    if (value === undefined || value === "" || !Number.isFinite(num) || num < 0) {
                      return Promise.reject(new Error("最低起送金额不能小于 0"));
                    }
                    if (num > 999999999.99) {
                      return Promise.reject(new Error("最低起送金额不能超过 999999999.99"));
                    }
                    return Promise.resolve();
                  },
                },
              ]}
            >
              <InputNumber<string>
                stringMode
                min="0.00"
                max="999999999.99"
                step="1"
                precision={2}
                prefix="¥"
                style={{ width: 260 }}
                placeholder="例如：50.00"
              />
            </Form.Item>
            <Alert
              showIcon
              type="info"
              title="规则说明"
              description="小程序结算页会实时读取此金额：订单商品总额未达门槛时，「送货上门」选项置灰不可选并提示本门槛金额与差额；达标后用户可切换送货上门并填写或选择收货地址。支付成功后商家上门扫码核销，用户不在家时支持商家实拍送达照片自动核销。"
            />
            <Flex align="center" justify="space-between" gap={16} wrap="wrap">
              <SettingMeta data={query.data} />
              <Button
                type="primary"
                htmlType="submit"
                icon={<SaveOutlined />}
                loading={save.isPending}
                disabled={!canUpdate || !dirty || conflict}
              >
                保存设置
              </Button>
            </Flex>
          </Form>
        </div>
      ) : null}
    </>
  );
}

export function SettingsPage() {
  const admin = useCurrentAdmin();
  const canReadSite = canAccess(admin, "settings:site:read");
  const canReadRegistration = canAccess(admin, "settings:registration:read");
  const canReadMiniapp = canAccess(admin, "settings:miniapp-registration:read");
  const canReadHomeDelivery = canAccess(admin, "settings:home-delivery:read");
  const items = useMemo(
    () => [
      ...(canReadSite
        ? [{ key: "site", label: "站点设置", children: <SiteSettingsTab canUpdate={canAccess(admin, "settings:site:update")} /> }]
        : []),
      ...(canReadRegistration
        ? [{ key: "registration", label: "注册设置", children: <RegistrationSettingsTab canUpdate={canAccess(admin, "settings:registration:update")} /> }]
        : []),
      ...(canReadMiniapp ? [{ key: "miniapp-registration", label: "小程序建号", children: <RegistrationSettingsTab miniapp canUpdate={canAccess(admin, "settings:miniapp-registration:update")} /> }] : []),
      ...(canReadHomeDelivery
        ? [{ key: "home-delivery", label: "送货上门", children: <HomeDeliverySettingsTab canUpdate={canAccess(admin, "settings:home-delivery:update")} /> }]
        : []),
    ],
    [admin, canReadRegistration, canReadSite, canReadMiniapp, canReadHomeDelivery],
  );

  if (items.length === 0) {
    return <Result status="403" title="无权访问系统设置" subTitle="请联系超级管理员分配设置查看权限。" />;
  }

  return (
    <PageFrame title="系统设置" description="管理站点资料、客服电话、既有注册策略、微信小程序首次建号策略与送货上门门槛。">
      <Tabs items={items} destroyOnHidden={false} />
    </PageFrame>
  );
}

export default SettingsPage;
