from collections.abc import Sequence
from uuid import UUID

from sqlalchemy import func, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.address import UserAddress
from app.db.models.identity import User


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


class AddressRepository:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def lock_owner(self, user_id: UUID) -> None:
        await self.session.execute(
            text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
            {"key": f"guizhouzhongying:addresses:{user_id}"},
        )

    async def list_for_user(self, user_id: UUID) -> list[UserAddress]:
        return list(
            await self.session.scalars(
                select(UserAddress)
                .where(UserAddress.user_id == user_id)
                .order_by(UserAddress.id)
                .execution_options(populate_existing=True)
            )
        )

    async def get(self, user_id: UUID, address_id: UUID) -> UserAddress | None:
        return (
            await self.session.scalars(
                select(UserAddress)
                .where(UserAddress.id == address_id, UserAddress.user_id == user_id)
                .execution_options(populate_existing=True)
            )
        ).one_or_none()

    async def get_by_id(self, address_id: UUID) -> UserAddress | None:
        return (
            await self.session.scalars(
                select(UserAddress).where(UserAddress.id == address_id).execution_options(populate_existing=True)
            )
        ).one_or_none()

    async def get_many_by_ids(self, address_ids: Sequence[UUID]) -> list[UserAddress]:
        if not address_ids:
            return []
        return list(
            await self.session.scalars(
                select(UserAddress)
                .where(UserAddress.id.in_(address_ids))
                .order_by(UserAddress.user_id, UserAddress.id)
                .execution_options(populate_existing=True)
            )
        )

    async def get_owner_summary(self, user_id: UUID) -> tuple[str, str | None, str | None] | None:
        row = (
            await self.session.execute(
                select(User.username, User.display_name, User.phone_e164).where(User.id == user_id)
            )
        ).one_or_none()
        if row is None:
            return None
        return (row[0], row[1], row[2])

    async def list_admin_page(
        self,
        *,
        page: int,
        page_size: int,
        user_id: UUID | None = None,
        search: str | None = None,
        is_default: bool | None = None,
    ) -> tuple[list[tuple[UserAddress, str, str | None, str | None]], int]:
        filters = []
        if user_id is not None:
            filters.append(UserAddress.user_id == user_id)
        if is_default is not None:
            filters.append(UserAddress.is_default.is_(is_default))
        cleaned = (search or "").strip()
        if cleaned:
            pattern = f"%{_escape_like(cleaned)}%"
            filters.append(
                or_(
                    UserAddress.receiver_name.ilike(pattern, escape="\\"),
                    UserAddress.mobile.ilike(pattern, escape="\\"),
                    UserAddress.province.ilike(pattern, escape="\\"),
                    UserAddress.city.ilike(pattern, escape="\\"),
                    UserAddress.district.ilike(pattern, escape="\\"),
                    UserAddress.street_address.ilike(pattern, escape="\\"),
                    User.username.ilike(pattern, escape="\\"),
                    User.display_name.ilike(pattern, escape="\\"),
                    User.phone_e164.ilike(pattern, escape="\\"),
                )
            )

        total = int(
            (
                await self.session.scalar(
                    select(func.count(UserAddress.id))
                    .select_from(UserAddress)
                    .join(User, User.id == UserAddress.user_id)
                    .where(*filters)
                )
            )
            or 0
        )
        rows = (
            await self.session.execute(
                select(UserAddress, User.username, User.display_name, User.phone_e164)
                .join(User, User.id == UserAddress.user_id)
                .where(*filters)
                .order_by(UserAddress.id.desc())
                .offset((page - 1) * page_size)
                .limit(page_size)
            )
        ).all()
        return [(row[0], row[1], row[2], row[3]) for row in rows], total

    async def flush(self) -> None:
        await self.session.flush()

    async def save(self, address: UserAddress) -> None:
        self.session.add(address)
        await self.session.flush()

    async def delete(self, address: UserAddress) -> None:
        await self.session.delete(address)
        await self.session.flush()
