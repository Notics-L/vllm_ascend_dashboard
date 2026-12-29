from pydantic import BaseModel, ConfigDict, Field


class BugfixPatch(BaseModel):
    """Only supplied fields are modified. Explicit null clears a value."""

    model_config = ConfigDict(extra="forbid", strict=True)
    revision: int = Field(ge=1)
    owner: str | None = None
    special_owner: str | None = None
    responsibility_area: str | None = None
    status: str | None = None
    closure_pr: str | None = None
    archive_scenario: str | None = None
