"""Preview accepts no client-supplied cart, prices or ownership fields."""

from pydantic import BaseModel, ConfigDict


class CheckoutPreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
