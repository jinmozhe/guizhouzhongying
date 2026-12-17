import { PageContainer } from "@ant-design/pro-components";
import type { ReactNode } from "react";
import { Alert, Button, Card, Empty, Spin, Typography } from "antd";

export function PageFrame({ title, description, action, children }: { title: string; description: string; action?: ReactNode; children: ReactNode }) {
  return (
    <PageContainer
      className="workspace-page"
      title={<Typography.Title id="page-heading" className="page-title" level={1}>{title}</Typography.Title>}
      content={description}
      extra={action}
      aria-labelledby="page-heading"
    >
      <Card className="workspace-panel" variant="borderless">
        {children}
      </Card>
    </PageContainer>
  );
}

export function QueryState({ loading, error, empty, onRetry }: { loading: boolean; error?: string; empty?: boolean; onRetry: () => void }) {
  if (loading) return <div className="center-state" role="status" aria-label="正在加载"><Spin /><Typography.Text type="secondary">正在加载</Typography.Text></div>;
  if (error) return <Alert showIcon type="error" title={error} action={<Button onClick={onRetry}>重试</Button>} />;
  if (empty) return <Empty description="暂无数据" />;
  return null;
}

const chinaDateTimeFormatter = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

export function formatTime(value: string | null | undefined): string {
  return value ? new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value)) : "-";
}

// 按中国标准时间（UTC+8）格式化为与小程序端订单信息一致的 YYYY/MM/DD HH:mm:ss。
export function formatChinaDateTime(value: string | null | undefined): string {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  let year = "";
  let month = "";
  let day = "";
  let hour = "";
  let minute = "";
  let second = "";
  for (const part of chinaDateTimeFormatter.formatToParts(date)) {
    if (part.type === "year") year = part.value;
    else if (part.type === "month") month = part.value;
    else if (part.type === "day") day = part.value;
    else if (part.type === "hour") hour = part.value;
    else if (part.type === "minute") minute = part.value;
    else if (part.type === "second") second = part.value;
  }
  return `${year}/${month}/${day} ${hour}:${minute}:${second}`;
}
