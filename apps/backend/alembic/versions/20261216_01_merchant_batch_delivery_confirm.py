"""扩展送货上门核销方式支持商家批量确认送达（merchant_confirm）。

Revision ID: 20261216_01
Revises: 20261206_01
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "20261216_01"
down_revision: str | None = "20261206_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # 扩展核销方式约束以支持商家免拍照确认送达（仅允许送货上门订单在应用层写入，不关联照片资产）。
    op.alter_column(
        "redemption_vouchers",
        "redemption_method",
        existing_type=sa.String(length=24),
        existing_nullable=True,
        comment="核销方式：扫码核销、拍照送达核销或商家确认送达",
    )
    op.drop_constraint("ck_redemption_method", "redemption_vouchers", type_="check")
    op.create_check_constraint(
        "ck_redemption_method",
        "redemption_vouchers",
        "redemption_method IS NULL OR redemption_method IN ('code_scan', 'photo_delivery', 'merchant_confirm')",
    )


def downgrade() -> None:
    op.drop_constraint("ck_redemption_method", "redemption_vouchers", type_="check")
    op.create_check_constraint(
        "ck_redemption_method",
        "redemption_vouchers",
        "redemption_method IS NULL OR redemption_method IN ('code_scan', 'photo_delivery')",
    )
    op.alter_column(
        "redemption_vouchers",
        "redemption_method",
        existing_type=sa.String(length=24),
        existing_nullable=True,
        comment="核销方式：扫码核销或拍照送达核销",
    )
