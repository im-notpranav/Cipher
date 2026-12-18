from typing import Any

from fastapi import Request
from fastapi.responses import JSONResponse

from cipher.contracts import (
    AuditAction,
    AuditWriteError,
    Decision,
    DenyReason,
    QueryDenied,
)

from .storage import event


class Failure(Exception):
    def __init__(self, code: str, status: int) -> None:
        self.code = code
        self.status = status


def body(code: str) -> dict[str, Any]:
    return {"reason_code": code, "message": code.replace("_", " ").capitalize()}


def denial(error: QueryDenied) -> dict[str, Any]:
    result = body(error.reason.value)
    if error.column:
        result["column"] = error.column.key
    if error.audit_seq is not None:
        result["audit_seq"] = error.audit_seq
    return result


def handle(request: Request, error: Exception) -> JSONResponse:
    if isinstance(error, Failure):
        payload = body(error.code)
        if error.status == 403 and hasattr(request.state, "actor"):
            # Only router-defined names, never paths, SQL, prompts or parameters.
            operation = getattr(request.scope.get("route"), "name", "session")
            draft = event(
                request.state.actor,
                AuditAction.ACCESS_DENIED,
                f"{operation} · {error.code}",
            )
            try:
                receipt = request.app.state.runtime.audit.append(
                    draft.model_copy(
                        update={
                            "decision": Decision.DENIED,
                            "deny_reason": DenyReason.PERMISSION,
                            "policy_version": request.state.policy.version,
                        }
                    )
                )
            except AuditWriteError:
                return JSONResponse(body("AUDIT_UNAVAILABLE"), 503)
            payload["audit_seq"] = receipt.seq
        return JSONResponse(payload, error.status)
    if isinstance(error, QueryDenied):
        status = {
            "PARSE_ERROR": 400,
            "ENGINE_ERROR": 502,
            "TIMEOUT": 504,
            "AUDIT_UNAVAILABLE": 503,
        }
        return JSONResponse(denial(error), status.get(error.reason, 403))
    return JSONResponse(body("AUDIT_UNAVAILABLE"), 503)
