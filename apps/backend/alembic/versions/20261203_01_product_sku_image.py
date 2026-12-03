"""为商品 SKU 表 product_skus 新增可选规格图片字段 image_asset_id 及部分索引。

Revision ID: 20261203_01
Revises: 20261201_02
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "20261203_01"
down_revision: str | None = "20261201_02"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "product_skus",
        sa.Column(
            "image_asset_id",
            sa.Uuid(),
            nullable=True,
            comment="可选 SKU 规格图片资产 ID",
        ),
    )
    op.create_foreign_key(
        "fk_product_skus_image_asset_id_assets",
        "product_skus",
        "assets",
        ["image_asset_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_index(
        "ix_product_skus_image_asset",
        "product_skus",
        ["image_asset_id"],
        unique=False,
        postgresql_where=sa.text("image_asset_id IS NOT NULL"),
    )


def downgrade() -> None:
    op.drop_index(
        "ix_product_skus_image_asset",
        table_name="product_skus",
        postgresql_where=sa.text("image_asset_id IS NOT NULL"),
    )
    op.drop_constraint("fk_product_skus_image_asset_id_assets", "product_skus", type_="foreignkey")
    op.drop_column("product_skus", "image_asset_id")
