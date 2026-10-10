"""The category contract describes the anonymous flat tree and numeric ID boundary."""

from app.core.config import Settings
from app.main import create_app


def test_categories_openapi_contract() -> None:
    schema = create_app(Settings()).openapi()
    operation = schema["paths"]["/api/v1/categories"]["get"]
    assert operation["operationId"] == "categories_list"
    assert not operation.get("security")
    assert not operation.get("parameters")
    assert operation["responses"]["200"]["content"]["application/json"]["schema"] == {
        "$ref": "#/components/schemas/CategoriesResponse"
    }
    components = schema["components"]["schemas"]
    assert components["CategoriesResponse"]["properties"]["items"]["items"] == {
        "$ref": "#/components/schemas/CategoryResponse"
    }
    category = components["CategoryResponse"]
    assert set(category["required"]) == {"id", "parent_id", "slug", "name", "description"}
    assert set(category["properties"]) == set(category["required"])
    assert category["properties"]["id"]["exclusiveMinimum"] == 0
    assert category["properties"]["id"]["maximum"] == 2**53 - 1
    assert category["properties"]["parent_id"]["anyOf"][1] == {"type": "null"}
