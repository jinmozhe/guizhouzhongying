from io import BytesIO

import pytest
from PIL import Image
from pydantic import ValidationError

from app.domains.settings.schemas import SiteLogoValue, SiteSettingValue
from app.services.settings_media import SettingsMediaStore


def _image_bytes(color: str) -> BytesIO:
    source = BytesIO()
    Image.new("RGB", (32, 24), color=color).save(source, format="PNG")
    source.seek(0)
    return source


def test_site_setting_normalizes_and_deduplicates_keywords() -> None:
    value = SiteSettingValue(
        name=" 贵州众赢 ",
        logo=None,
        title=" 贵州众赢官网 ",
        keywords=[" 科技 ", "科技", "网络"],
        description=" 站点描述 ",
        customer_service_phone=" 13800138000 ",
    )

    assert value.name == "贵州众赢"
    assert value.title == "贵州众赢官网"
    assert value.keywords == ["科技", "网络"]
    assert value.description == "站点描述"
    assert value.customer_service_phone == "13800138000"


def test_site_setting_normalizes_and_validates_customer_service_phone() -> None:
    empty_value = SiteSettingValue(
        name="贵州众赢",
        logo=None,
        title="贵州众赢",
        keywords=[],
        description="",
        customer_service_phone="   ",
    )
    assert empty_value.customer_service_phone is None

    legacy_value = SiteSettingValue.model_validate(
        {
            "name": "贵州众赢",
            "logo": None,
            "title": "贵州众赢",
            "keywords": [],
            "description": "",
        }
    )
    assert legacy_value.customer_service_phone is None

    hotline_value = SiteSettingValue(
        name="贵州众赢",
        logo=None,
        title="贵州众赢",
        keywords=[],
        description="",
        customer_service_phone=" 400-123-4567 ",
    )
    assert hotline_value.customer_service_phone == "400-123-4567"

    with pytest.raises(ValidationError):
        SiteSettingValue(
            name="贵州众赢",
            logo=None,
            title="贵州众赢",
            keywords=[],
            description="",
            customer_service_phone="abc12345",
        )

    with pytest.raises(ValidationError):
        SiteSettingValue(
            name="贵州众赢",
            logo=None,
            title="贵州众赢",
            keywords=[],
            description="",
            customer_service_phone="1234",
        )


def test_site_setting_rejects_overlong_keyword() -> None:
    with pytest.raises(ValidationError):
        SiteSettingValue(
            name="贵州众赢",
            logo=None,
            title="贵州众赢",
            keywords=["x" * 65],
            description="",
        )


@pytest.mark.asyncio
async def test_settings_media_rejects_non_image(tmp_path) -> None:
    store = SettingsMediaStore(tmp_path / "settings-media")

    with pytest.raises(ValueError, match="invalid_image"):
        await store.stage_site_logo(BytesIO(b"<svg></svg>"))


@pytest.mark.asyncio
async def test_settings_media_rollback_restores_previous_logo(tmp_path) -> None:
    store = SettingsMediaStore(tmp_path / "settings-media")
    first = await store.stage_site_logo(_image_bytes("red"))
    initial = await store.prepare_replace(staged=first, old_logo=None, old_revision=1, new_revision=2)
    await store.finalize(initial)
    assert initial.new_logo is not None
    first_logo = SiteLogoValue.model_validate(initial.new_logo)
    assert first_logo.path.startswith("site/logo-")
    assert await store.validate_logo(first_logo)

    second = await store.stage_site_logo(_image_bytes("blue"))
    replacement = await store.prepare_replace(
        staged=second,
        old_logo=first_logo,
        old_revision=2,
        new_revision=3,
    )
    assert replacement.new_logo is not None
    assert SiteLogoValue.model_validate(replacement.new_logo).path != first_logo.path
    await store.rollback(replacement)

    assert await store.validate_logo(first_logo)
    assert not await store.validate_logo(SiteLogoValue.model_validate(replacement.new_logo))
