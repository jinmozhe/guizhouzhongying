"""扩展核销凭证支持管理端受控确认完成（admin_confirm 与 redeemed_by_admin_id）。

Revision ID: 20261216_02
Revises: 20261216_01
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "20261216_02"
down_revision: str | None = "20261216_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "redemption_vouchers",
        sa.Column(
            "redeemed_by_admin_id",
            sa.Uuid(),
            nullable=True,
            comment="后台代确认完成管理员",
        ),
    )
    op.create_foreign_key(
        "fk_redemption_vouchers_redeemed_by_admin_id_admins",
        "redemption_vouchers",
        "admins",
        ["redeemed_by_admin_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.alter_column(
        "redemption_vouchers",
        "redemption_method",
        existing_type=sa.String(length=24),
        existing_nullable=True,
        comment="核销方式：扫码核销、拍照送达核销、商家确认送达或管理员确认完成",
    )
    op.drop_constraint("ck_redemption_fact", "redemption_vouchers", type_="check")
    op.drop_constraint("ck_redemption_method", "redemption_vouchers", type_="check")
    op.create_check_constraint(
        "ck_redemption_method",
        "redemption_vouchers",
        "redemption_method IS NULL OR redemption_method IN "
        "('code_scan', 'photo_delivery', 'merchant_confirm', 'admin_confirm')",
    )
    op.create_check_constraint(
        "ck_redemption_fact",
        "redemption_vouchers",
        "(status = 'redeemed') = (redeemed_at IS NOT NULL AND redemption_method IS NOT NULL AND "
        "((redemption_method = 'admin_confirm' AND redeemed_by_admin_id IS NOT NULL AND redeemed_by_id IS NULL) OR "
        "(redemption_method <> 'admin_confirm' AND redeemed_by_id IS NOT NULL AND redeemed_by_admin_id IS NULL)))",
    )


def downgrade() -> None:
    op.drop_constraint("ck_redemption_fact", "redemption_vouchers", type_="check")
    op.drop_constraint("ck_redemption_method", "redemption_vouchers", type_="check")
    op.create_check_constraint(
        "ck_redemption_method",
        "redemption_vouchers",
        "redemption_method IS NULL OR redemption_method IN ('code_scan', 'photo_delivery', 'merchant_confirm')",
    )
    op.create_check_constraint(
        "ck_redemption_fact",
        "redemption_vouchers",
        "(status = 'redeemed') = (redeemed_at IS NOT NULL AND redeemed_by_id IS NOT NULL AND redemption_method IS NOT NULL)",
    )
    op.alter_column(
        "redemption_vouchers",
        "redemption_method",
        existing_type=sa.String(length=24),
        existing_nullable=True,
        comment="核销方式：扫码核销、拍照送达核销或商家确认送达",
    )
    op.drop_constraint(
        "fk_redemption_vouchers_redeemed_by_admin_id_admins",
        "redemption_vouchers",
        type_="foreignkey",
    )
    op.drop_column("redemption_vouchers", "redeemed_by_admin_id")
