"""广告模块 FastAPI 依赖注入定义。"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated

from fastapi import Depends, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt import InvalidTokenError
from sqlalchemy.exc import SQLAlchemyError

from app.api.dependencies import (
    CurrentAdmin,
    DatabaseSession,
    get_current_admin,
    get_request_settings,
    get_resources,
)
from app.core.request_metadata import request_metadata
from app.core.security import decode_access_token
from app.db.repositories import SessionRepository
from app.services.admin_audit import AdminAuditCoordinator
from app.services.advertising import AdvertisingService
from app.services.security_events import AuditCoordinator


def get_public_advertising(session: DatabaseSession) -> AdvertisingService:
    return AdvertisingService(session)


def get_admin_advertising(
    request: Request,
    session: DatabaseSession,
    current: Annotated[CurrentAdmin, Depends(get_current_admin)],
) -> AdvertisingService:
    return AdvertisingService(
        session,
        actor_id=current.admin.id,
        audit=AdminAuditCoordinator(
            audit=AuditCoordinator(
                session=session,
                session_factory=get_resources(request).session_factory,
                actor_id=current.admin.id,
                metadata=request_metadata(request),
            ),
            session=session,
            actor_id=current.admin.id,
            session_id=current.login_session.id,
        ),
    )


async def get_optional_consumer_is_member(
    request: Request,
    session: DatabaseSession,
    credentials: Annotated[
        HTTPAuthorizationCredentials | None, Depends(HTTPBearer(auto_error=False, scheme_name="ConsumerBearer"))
    ],
) -> bool:
    """可选识别消费者会员状态（已绑手机号为 True，游客或无效令牌回落为 False，绝不阻断公开广告读取）。"""
    if credentials is None or credentials.scheme.lower() != "bearer" or len(credentials.credentials) > 4096:
        return False
    settings = get_request_settings(request)
    if not settings.miniapp_login_enabled or get_resources(request).redis is None:
        return False
    secret, _ = settings.miniapp_secrets()
    try:
        claims = decode_access_token(
            credentials.credentials, audience="pinjie-miniapp", issuer=settings.jwt_issuer, secret=secret
        )
        current = await SessionRepository(session).get_web(claims.session_id)
    except InvalidTokenError, SQLAlchemyError:
        return False
    if (
        current is None
        or current.user_id != claims.subject_id
        or current.credential_profile != "miniapp_bearer"
        or current.client_id != "pinjie-miniapp"
        or current.csrf_digest is not None
    ):
        return False
    now = datetime.now(UTC)
    if (
        current.revoked_at is not None
        or claims.credential_version != current.user.credential_version
        or current.idle_expires_at <= now
        or current.absolute_expires_at <= now
        or not current.user.is_active
        or current.user.deleted_at is not None
    ):
        return False
    return bool(current.user.phone_bound)


PublicAdvertising = Annotated[AdvertisingService, Depends(get_public_advertising)]
AdminAdvertising = Annotated[AdvertisingService, Depends(get_admin_advertising)]
OptionalConsumerIsMember = Annotated[bool, Depends(get_optional_consumer_is_member)]

__all__ = [
    "AdminAdvertising",
    "OptionalConsumerIsMember",
    "PublicAdvertising",
    "get_admin_advertising",
    "get_optional_consumer_is_member",
    "get_public_advertising",
]
