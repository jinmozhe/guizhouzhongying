import type { AssetRead } from "@pinjie/api-client";
import {
  DeleteOutlined,
  FolderOpenOutlined,
  PictureOutlined,
  UploadOutlined,
} from "@ant-design/icons";
import { Alert, App, Button, Flex, Image, Space, Tooltip, Typography, Upload, theme } from "antd";
import type { UploadProps } from "antd";
import { useRef, useState } from "react";

import { StandardConfirmModal } from "@/components/StandardConfirmModal";
import { AssetSelectModal } from "@/components/Uploader";
import { adminApi } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/http";

export type SkuImagePickerProps = {
  compact?: boolean;
  disabled?: boolean;
  onChange?: (assetId: string | null, url: string | null) => void;
  url?: string | null;
  value?: string | null;
};

const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_UPLOAD_MB = 20;

export function SkuImagePicker({
  value,
  url,
  onChange,
  disabled = false,
  compact = false,
}: SkuImagePickerProps) {
  const { message } = App.useApp();
  const { token } = theme.useToken();
  const [uploading, setUploading] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [error, setError] = useState<string>();
  const busyRef = useRef(false);

  const handleUpload = async (file: globalThis.File) => {
    if (disabled || busyRef.current) return;
    if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
      const msg = "仅支持 JPG、PNG 或 WebP 静态图片";
      setError(msg);
      if (compact) message.error(msg);
      return;
    }
    if (file.size > MAX_UPLOAD_MB * 1024 * 1024) {
      const msg = `图片原图大小不能超过 ${MAX_UPLOAD_MB} MB`;
      setError(msg);
      if (compact) message.error(msg);
      return;
    }
    busyRef.current = true;
    setUploading(true);
    setError(undefined);
    try {
      const asset = await adminApi.uploadAsset(file, "product", "product_gallery");
      onChange?.(asset.id, asset.url);
      message.success("规格图片上传成功，已自动优化为 WebP");
    } catch (caught) {
      const msg = errorMessage(caught);
      setError(msg);
      if (compact) message.error(msg);
    } finally {
      busyRef.current = false;
      setUploading(false);
    }
  };

  const beforeUpload: UploadProps["beforeUpload"] = (file) => {
    void handleUpload(file as globalThis.File);
    return Upload.LIST_IGNORE;
  };

  const handleSelectAsset = (asset: AssetRead) => {
    setError(undefined);
    onChange?.(asset.id, asset.url);
    message.success("已从素材库选择规格图片");
  };

  const handleRemove = async () => {
    onChange?.(null, null);
    setConfirmRemove(false);
    setError(undefined);
    message.success("已移除规格图片，保存后生效");
  };

  const hasImage = Boolean(url || value);

  if (compact) {
    return (
      <>
        <Flex align="center" gap={6} wrap={false}>
          <div
            style={{
              width: 38,
              height: 38,
              borderRadius: token.borderRadiusSM,
              border: `1px ${hasImage ? "solid" : "dashed"} ${token.colorBorder}`,
              backgroundColor: token.colorFillQuaternary,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              overflow: "hidden",
              flexShrink: 0,
            }}
          >
            {url ? (
              <Image
                src={url}
                alt="规格图片"
                width={38}
                height={38}
                style={{ objectFit: "cover", display: "block" }}
              />
            ) : (
              <PictureOutlined style={{ fontSize: 16, color: token.colorTextQuaternary }} />
            )}
          </div>
          <Space size={2}>
            <Upload
              accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
              beforeUpload={beforeUpload}
              disabled={disabled || uploading}
              maxCount={1}
              showUploadList={false}
            >
              <Tooltip title={hasImage ? "重新上传规格图片" : "上传规格图片"}>
                <Button
                  size="small"
                  type="text"
                  icon={<UploadOutlined />}
                  loading={uploading}
                  disabled={disabled}
                  aria-label="上传规格图片"
                />
              </Tooltip>
            </Upload>
            <Tooltip title="从素材库选择规格图片">
              <Button
                size="small"
                type="text"
                icon={<FolderOpenOutlined />}
                disabled={disabled || uploading}
                aria-label="从素材库选择规格图片"
                onClick={() => setModalOpen(true)}
              />
            </Tooltip>
            {hasImage && (
              <Tooltip title="移除规格图片">
                <Button
                  size="small"
                  type="text"
                  danger
                  icon={<DeleteOutlined />}
                  disabled={disabled || uploading}
                  aria-label="移除规格图片"
                  onClick={() => setConfirmRemove(true)}
                />
              </Tooltip>
            )}
          </Space>
        </Flex>
        <AssetSelectModal
          open={modalOpen}
          scene="product"
          title="从素材库选择规格图片"
          selectedAssetId={value}
          onClose={() => setModalOpen(false)}
          onSelect={handleSelectAsset}
        />
        <StandardConfirmModal
          open={confirmRemove}
          title="移除规格图片"
          description="将清除该规格的专属图片关联，保存后生效；未设置规格图时，小程序将自动显示商品主图。"
          loading={false}
          onCancel={() => setConfirmRemove(false)}
          onConfirm={handleRemove}
        />
      </>
    );
  }

  return (
    <Flex vertical gap={8}>
      <Flex align="center" gap={16} wrap="wrap">
        <div
          style={{
            width: 84,
            height: 84,
            borderRadius: token.borderRadiusLG,
            border: `1px ${hasImage ? "solid" : "dashed"} ${token.colorBorder}`,
            backgroundColor: token.colorFillQuaternary,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            overflow: "hidden",
            flexShrink: 0,
          }}
        >
          {url ? (
            <Image
              src={url}
              alt="规格图片"
              width={84}
              height={84}
              style={{ objectFit: "cover", display: "block" }}
            />
          ) : (
            <Flex vertical align="center" gap={4}>
              <PictureOutlined style={{ fontSize: 22, color: token.colorTextQuaternary }} />
              <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                跟随主图
              </Typography.Text>
            </Flex>
          )}
        </div>
        <Flex vertical gap={8}>
          <Space size={8} wrap>
            <Upload
              accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
              beforeUpload={beforeUpload}
              disabled={disabled || uploading}
              maxCount={1}
              showUploadList={false}
            >
              <Button
                size="small"
                icon={<UploadOutlined />}
                loading={uploading}
                disabled={disabled}
              >
                {hasImage ? "重新上传" : "上传图片"}
              </Button>
            </Upload>
            <Button
              size="small"
              icon={<FolderOpenOutlined />}
              disabled={disabled || uploading}
              onClick={() => setModalOpen(true)}
            >
              从素材库选择
            </Button>
            {hasImage && (
              <Button
                size="small"
                danger
                icon={<DeleteOutlined />}
                disabled={disabled || uploading}
                onClick={() => setConfirmRemove(true)}
              >
                移除
              </Button>
            )}
          </Space>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            选填；未上传时小程序切换该规格默认显示商品主图。支持 JPG、PNG、WebP，自动压缩优化。
          </Typography.Text>
        </Flex>
      </Flex>
      {error && <Alert showIcon type="error" title={error} />}
      <AssetSelectModal
        open={modalOpen}
        scene="product"
        title="从素材库选择规格图片"
        selectedAssetId={value}
        onClose={() => setModalOpen(false)}
        onSelect={handleSelectAsset}
      />
      <StandardConfirmModal
        open={confirmRemove}
        title="移除规格图片"
        description="将清除该规格的专属图片关联，保存后生效；未设置规格图时，小程序将自动显示商品主图。"
        loading={false}
        onCancel={() => setConfirmRemove(false)}
        onConfirm={handleRemove}
      />
    </Flex>
  );
}

export default SkuImagePicker;
