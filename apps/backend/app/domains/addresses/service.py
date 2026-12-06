from collections import defaultdict
from collections.abc import Sequence
from uuid import UUID

from app.core.error_codes import ErrorCode
from app.core.exceptions import AppException
from app.core.pagination import PageResult
from app.db.models.address import UserAddress

from .repository import AddressRepository
from .schemas import AddressInput, AddressRead, AddressUpdate, AdminAddressCreate, AdminAddressRead


class AddressService:
    def __init__(self, repository: AddressRepository) -> None:
        self.repository = repository

    @staticmethod
    def _to_admin_read(
        row: UserAddress,
        username: str,
        display_name: str | None,
        user_phone_e164: str | None,
    ) -> AdminAddressRead:
        return AdminAddressRead(
            id=row.id,
            revision=row.revision,
            user_id=row.user_id,
            username=username,
            display_name=display_name,
            user_phone_e164=user_phone_e164,
            receiver_name=row.receiver_name,
            mobile=row.mobile,
            province_code=row.province_code,
            city_code=row.city_code,
            district_code=row.district_code,
            province=row.province,
            city=row.city,
            district=row.district,
            street_address=row.street_address,
            is_default=row.is_default,
            created_at=row.created_at,
            updated_at=row.updated_at,
        )

    async def list_for_user(self, user_id: UUID) -> list[AddressRead]:
        rows = await self.repository.list_for_user(user_id)
        rows.sort(key=lambda row: not row.is_default)
        return [AddressRead.model_validate(row) for row in rows]

    async def admin_page(
        self,
        *,
        page: int,
        page_size: int,
        user_id: UUID | None = None,
        search: str | None = None,
        is_default: bool | None = None,
    ) -> PageResult[AdminAddressRead]:
        rows, total = await self.repository.list_admin_page(
            page=page,
            page_size=page_size,
            user_id=user_id,
            search=search,
            is_default=is_default,
        )
        return PageResult.create(
            items=[
                self._to_admin_read(addr, username, display_name, phone) for addr, username, display_name, phone in rows
            ],
            total=total,
            page=page,
            page_size=page_size,
        )

    async def snapshot(self, user_id: UUID, address_id: UUID, *, lock: bool = False) -> AddressRead:
        if lock:
            await self.repository.lock_owner(user_id)
        return AddressRead.model_validate(await self._get(user_id, address_id))

    async def _get(self, user_id: UUID, address_id: UUID) -> UserAddress:
        row = await self.repository.get(user_id, address_id)
        if row is None:
            raise AppException(status_code=404, code=ErrorCode.ADDRESS_NOT_FOUND, message="收货地址不存在")
        return row

    async def _clear_defaults(self, rows: list[UserAddress]) -> None:
        for row in rows:
            if row.is_default:
                row.is_default = False
                row.revision += 1
        await self.repository.flush()

    async def create(self, user_id: UUID, data: AddressInput) -> AddressRead:
        row = await self._create_row(user_id, data)
        return AddressRead.model_validate(row)

    async def _create_row(self, user_id: UUID, data: AddressInput) -> UserAddress:
        await self.repository.lock_owner(user_id)
        rows = await self.repository.list_for_user(user_id)
        if len(rows) >= 20:
            raise AppException(status_code=409, code=ErrorCode.ADDRESS_LIMIT, message="最多保存二十条收货地址")
        default = data.is_default or not rows
        if default:
            await self._clear_defaults(rows)
        row = UserAddress(user_id=user_id, **data.model_dump(exclude={"is_default"}), is_default=default, revision=1)
        await self.repository.save(row)
        return row

    async def admin_create(self, data: AdminAddressCreate) -> AdminAddressRead:
        owner = await self.repository.get_owner_summary(data.user_id)
        if owner is None:
            raise AppException(status_code=404, code=ErrorCode.USER_NOT_FOUND, message="目标用户不存在")
        row = await self._create_row(data.user_id, AddressInput(**data.model_dump(exclude={"user_id"})))
        return self._to_admin_read(row, owner[0], owner[1], owner[2])

    async def update(self, user_id: UUID, address_id: UUID, data: AddressUpdate) -> AddressRead:
        row = await self._update_row(user_id, address_id, data)
        return AddressRead.model_validate(row)

    async def _update_row(self, user_id: UUID, address_id: UUID, data: AddressUpdate) -> UserAddress:
        await self.repository.lock_owner(user_id)
        row = await self._get(user_id, address_id)
        self._check_revision(row, data.revision)
        if data.is_default and not row.is_default:
            await self._clear_defaults(await self.repository.list_for_user(user_id))
        row.receiver_name = data.receiver_name
        row.mobile = data.mobile
        row.province_code = data.province_code
        row.city_code = data.city_code
        row.district_code = data.district_code
        row.province = data.province
        row.city = data.city
        row.district = data.district
        row.street_address = data.street_address
        row.is_default = data.is_default
        row.revision += 1
        await self.repository.save(row)
        return row

    async def admin_update(self, address_id: UUID, data: AddressUpdate) -> AdminAddressRead:
        existing = await self.repository.get_by_id(address_id)
        if existing is None:
            raise AppException(status_code=404, code=ErrorCode.ADDRESS_NOT_FOUND, message="收货地址不存在")
        row = await self._update_row(existing.user_id, address_id, data)
        owner = await self.repository.get_owner_summary(row.user_id)
        if owner is None:
            raise AppException(status_code=404, code=ErrorCode.USER_NOT_FOUND, message="目标用户不存在")
        return self._to_admin_read(row, owner[0], owner[1], owner[2])

    async def delete(self, user_id: UUID, address_id: UUID, revision: int) -> None:
        await self.repository.lock_owner(user_id)
        row = await self._get(user_id, address_id)
        self._check_revision(row, revision)
        was_default = row.is_default
        await self.repository.delete(row)
        if was_default:
            rows = await self.repository.list_for_user(user_id)
            if rows:
                rows[0].is_default = True
                rows[0].revision += 1
                await self.repository.flush()

    async def admin_delete(self, address_id: UUID, revision: int) -> tuple[UUID, str]:
        existing = await self.repository.get_by_id(address_id)
        if existing is None:
            raise AppException(status_code=404, code=ErrorCode.ADDRESS_NOT_FOUND, message="收货地址不存在")
        owner_id = existing.user_id
        receiver_name = existing.receiver_name
        await self.delete(owner_id, address_id, revision)
        return owner_id, receiver_name

    async def admin_delete_batch(self, targets: Sequence[tuple[UUID, int]]) -> int:
        expected_revisions = {address_id: revision for address_id, revision in targets}
        ordered_ids = sorted(expected_revisions.keys())
        found = await self.repository.get_many_by_ids(ordered_ids)
        if len(found) != len(ordered_ids):
            raise AppException(
                status_code=404,
                code=ErrorCode.ADDRESS_NOT_FOUND,
                message="部分收货地址不存在，批量删除已取消",
            )

        grouped: dict[UUID, list[UUID]] = defaultdict(list)
        for item in found:
            grouped[item.user_id].append(item.id)

        # 按所属用户 UUID 升序加锁，避免并发死锁，并在事务内保证每个受影响用户的默认地址一致性
        for user_id in sorted(grouped.keys()):
            await self.repository.lock_owner(user_id)
            deleted_default = False
            for address_id in sorted(grouped[user_id]):
                row = await self._get(user_id, address_id)
                self._check_revision(row, expected_revisions[address_id])
                if row.is_default:
                    deleted_default = True
                await self.repository.delete(row)
            if deleted_default:
                remaining = await self.repository.list_for_user(user_id)
                if remaining and not any(item.is_default for item in remaining):
                    remaining[0].is_default = True
                    remaining[0].revision += 1
                    await self.repository.flush()
        return len(ordered_ids)

    @staticmethod
    def _check_revision(row: UserAddress, revision: int) -> None:
        if row.revision != revision:
            raise AppException(
                status_code=409, code=ErrorCode.ADDRESS_REVISION_CONFLICT, message="收货地址已变更，请重新读取"
            )
