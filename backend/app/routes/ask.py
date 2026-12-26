"""
Ask endpoint — the AI trainer. Takes the user's question plus what the
app knows right now (station, step, detection state), returns a short
grounded answer. All prompt building lives in ask_spai.py, all provider
stuff lives in llm_client.py, this file is just HTTP.
"""

from fastapi import APIRouter, Depends, HTTPException
from fastapi.concurrency import run_in_threadpool
from typing import Literal

from pydantic import BaseModel, Field, model_validator

from app import protocol, security
from app.ask_spai import ask_spai, STATION_SCRIPTS
from app.llm_client import LLMError
from app.logging_config import get_logger

router = APIRouter()
logger = get_logger(__name__)


class Turn(BaseModel):
    role: Literal["user", "spai", "assistant"]
    text: str = Field(..., max_length=1000)


class AskRequest(BaseModel):
    # Empty only when SPAI speaks up on its own (trigger other than "question").
    question: str = Field("", max_length=500)
    station: str = Field(..., max_length=60, description="e.g. decontamination, tray_assembly")
    step_index: int = Field(0, ge=0, le=200, description="0-based index of current step")
    detection_summary: str = Field("", max_length=800)
    # Earlier turns of this conversation, oldest first. Older apps send none.
    history: list[Turn] = Field(default_factory=list, max_length=20)
    trigger: Literal["question", "step_started", "step_completed"] = "question"

    @model_validator(mode="after")
    def _question_needed(self):
        if self.trigger == "question" and not self.question.strip():
            raise ValueError("question is required")
        return self


@router.post("/ask")
async def ask(req: AskRequest, device: dict = Depends(security.current_device)) -> dict:
    # Every question is a paid AI call. A paired headset asks a few a minute
    # at most; a leaked headset token shouldn't be able to run up the bill.
    if not security.ask_limiter.hit(device["id"]):
        raise HTTPException(status_code=429, detail="Lots of questions at once. Give it a minute, then ask again.")

    # Bad station name is the caller's fault -> 400, not 500.
    if req.station not in STATION_SCRIPTS:
        raise HTTPException(
            status_code=400,
            detail=f"Unknown station '{req.station}'. Known: {', '.join(STATION_SCRIPTS)}",
        )

    try:
        # requests is blocking, so run it in a worker thread same as inference.
        steps = protocol.steps_for(protocol.for_org(device["org_id"]), req.station)
        answer = await run_in_threadpool(
            ask_spai, req.station, req.step_index, req.detection_summary, req.question, steps,
            [t.model_dump() for t in req.history], req.trigger,
        )
    except LLMError as e:
        logger.error("LLM call failed: %s", e)
        # 503 = service unavailable, tells the app to show a retry message
        # instead of pretending the AI answered.
        raise HTTPException(status_code=503, detail="AI assistant is unavailable right now.")

    logger.info("Ask answered: station=%s step=%d trigger=%s turns=%d",
                req.station, req.step_index, req.trigger, len(req.history))
    return {
        "answer": answer,
        "station": req.station,
        "step_index": req.step_index,
    }
