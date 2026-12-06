"""支持送货上门订单类型、最低起送金额默认配置与商家拍照自动核销凭证。

Revision ID: 20261206_01
Revises: 20261203_01
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "20261206_01"
down_revision: str | None = "20261203_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_HOME_DELIVERY_SETTING_ID = "0198f8a0-0000-7000-8000-000000000006"

_OLD_ORDER_ADDRESS_CHECK = (
    "(fulfillment_mode = 'local' AND merchant_id IS NOT NULL AND address_snapshot IS NULL AND freight_amount = 0) OR "
    "(fulfillment_mode = 'legacy' AND points_deduction = 0 AND "
    "((product_type = 'physical' AND address_snapshot IS NOT NULL AND jsonb_typeof(address_snapshot) = 'object') OR "
    "(product_type = 'virtual' AND address_snapshot IS NULL)))"
)
_NEW_ORDER_ADDRESS_CHECK = (
    "(fulfillment_mode = 'local' AND merchant_id IS NOT NULL AND address_snapshot IS NULL AND freight_amount = 0) OR "
    "(fulfillment_mode = 'home_delivery' AND merchant_id IS NOT NULL AND address_snapshot IS NOT NULL AND "
    "jsonb_typeof(address_snapshot) = 'object' AND freight_amount = 0) OR "
    "(fulfillment_mode = 'legacy' AND points_deduction = 0 AND "
    "((product_type = 'physical' AND address_snapshot IS NOT NULL AND jsonb_typeof(address_snapshot) = 'object') OR "
    "(product_type = 'virtual' AND address_snapshot IS NULL)))"
)


def upgrade() -> None:
    # 1. 初始化送货上门起送金额系统设置（默认 50.00 元，幂等写入）
    settings_table = sa.table(
        "system_settings",
        sa.column("id", sa.Uuid()),
        sa.column("setting_group", sa.String()),
        sa.column("setting_value", postgresql.JSONB()),
        sa.column("revision", sa.Integer()),
        sa.column("updated_by", sa.Uuid()),
        sa.column("created_at", sa.DateTime(timezone=True)),
        sa.column("updated_at", sa.DateTime(timezone=True)),
    )
    now = datetime.now(UTC)
    op.execute(
        postgresql.insert(settings_table)
        .values(
            id=uuid.UUID(_HOME_DELIVERY_SETTING_ID),
            setting_group="home_delivery",
            setting_value={"schema_version": 1, "min_order_amount": "50.00"},
            revision=1,
            updated_by=None,
            created_at=now,
            updated_at=now,
        )
        .on_conflict_do_nothing(index_elements=["setting_group"])
    )

    # 2. 扩展订单表履约类型约束，支持 home_delivery（送货上门）
    op.alter_column(
        "orders",
        "fulfillment_mode",
        existing_type=sa.String(length=16),
        comment="历史履约、到店核销或送货上门",
    )
    op.drop_constraint("ck_order_address_snapshot", "orders", type_="check")
    op.create_check_constraint(
        "ck_order_fulfillment_mode",
        "orders",
        "fulfillment_mode IN ('local', 'home_delivery', 'legacy')",
    )
    op.create_check_constraint(
        "ck_order_address_snapshot",
        "orders",
        _NEW_ORDER_ADDRESS_CHECK,
    )

    # 3. 扩展核销凭证表：支持扫码核销与送货上门拍照自动核销留证
    op.add_column(
        "redemption_vouchers",
        sa.Column(
            "redemption_method",
            sa.String(length=24),
            nullable=True,
            comment="核销方式：扫码核销或拍照送达核销",
        ),
    )
    op.add_column(
        "redemption_vouchers",
        sa.Column(
            "delivery_proof_asset_id",
            sa.Uuid(),
            nullable=True,
            comment="送货上门拍照核销的送达照片资产",
        ),
    )
    op.create_foreign_key(
        "fk_redemption_vouchers_delivery_proof_asset_id_assets",
        "redemption_vouchers",
        "assets",
        ["delivery_proof_asset_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_index(
        "ix_redemption_delivery_proof_asset",
        "redemption_vouchers",
        ["delivery_proof_asset_id"],
        unique=False,
        postgresql_where=sa.text("delivery_proof_asset_id IS NOT NULL"),
    )

    # 回填历史已核销凭证为扫码核销
    op.execute(
        sa.text(
            "UPDATE redemption_vouchers SET redemption_method = 'code_scan' "
            "WHERE status = 'redeemed' AND redemption_method IS NULL"
        )
    )

    op.drop_constraint("ck_redemption_fact", "redemption_vouchers", type_="check")
    op.create_check_constraint(
        "ck_redemption_fact",
        "redemption_vouchers",
        "(status = 'redeemed') = (redeemed_at IS NOT NULL AND redeemed_by_id IS NOT NULL AND redemption_method IS NOT NULL)",
    )
    op.create_check_constraint(
        "ck_redemption_method",
        "redemption_vouchers",
        "redemption_method IS NULL OR redemption_method IN ('code_scan', 'photo_delivery')",
    )
    op.create_check_constraint(
        "ck_redemption_delivery_proof",
        "redemption_vouchers",
        "(redemption_method = 'photo_delivery' AND delivery_proof_asset_id IS NOT NULL) OR "
        "((redemption_method IS NULL OR redemption_method <> 'photo_delivery') AND delivery_proof_asset_id IS NULL)",
    )


def downgrade() -> None:
    op.drop_constraint("ck_redemption_delivery_proof", "redemption_vouchers", type_="check")
    op.drop_constraint("ck_redemption_method", "redemption_vouchers", type_="check")
    op.drop_constraint("ck_redemption_fact", "redemption_vouchers", type_="check")
    op.create_check_constraint(
        "ck_redemption_fact",
        "redemption_vouchers",
        "(status = 'redeemed') = (redeemed_at IS NOT NULL AND redeemed_by_id IS NOT NULL)",
    )
    op.drop_index(
        "ix_redemption_delivery_proof_asset",
        table_name="redemption_vouchers",
        postgresql_where=sa.text("delivery_proof_asset_id IS NOT NULL"),
    )
    op.drop_constraint(
        "fk_redemption_vouchers_delivery_proof_asset_id_assets",
        "redemption_vouchers",
        type_="foreignkey",
    )
    op.drop_column("redemption_vouchers", "delivery_proof_asset_id")
    op.drop_column("redemption_vouchers", "redemption_method")

    op.drop_constraint("ck_order_address_snapshot", "orders", type_="check")
    op.drop_constraint("ck_order_fulfillment_mode", "orders", type_="check")
    op.create_check_constraint(
        "ck_order_address_snapshot",
        "orders",
        _OLD_ORDER_ADDRESS_CHECK,
    )
    op.alter_column(
        "orders",
        "fulfillment_mode",
        existing_type=sa.String(length=16),
        comment="历史履约或到店核销",
    )

    op.execute(sa.text("DELETE FROM system_settings WHERE setting_group = 'home_delivery'"))
