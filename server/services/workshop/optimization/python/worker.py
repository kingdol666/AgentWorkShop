#!/usr/bin/env python
"""
Optimizer Solver Worker(长驻子进程,NDJSON over stdin/stdout)。

约束(plan B.9.3):
  - stdout **只允许协议帧**;日志一律 stderr;
  - 每进程同时只跑 1 个 solve;请求级 deadlineMs 由 TS 侧硬超时兜底;
  - op: solve{cancel_check} / cancel / ping;
  - 协作取消:主线程读 stdin 置位 Event;求解线程在迭代分段间检查;
    不响应协作取消的长计算由 TS 直接终止本进程(单任务独占进程,安全兜底)。
"""
from __future__ import annotations

import json
import os
import sys
import threading
import traceback
from typing import Any, TextIO

from problems import check_finite, solve_linear_mpc, solve_steady_response

PROTOCOL_VERSION = 1

_emit_lock = threading.Lock()
_protocol_out: TextIO | None = None
_state_lock = threading.Lock()
_cancel = threading.Event()
_active_req: str | None = None


def emit(frame: dict[str, Any]) -> None:
    line = json.dumps(frame, ensure_ascii=False, separators=(",", ":")) + "\n"
    with _emit_lock:
        stream = _protocol_out if _protocol_out is not None else sys.stdout
        stream.write(line)
        stream.flush()


def log(message: str) -> None:
    sys.stderr.write(message + "\n")
    sys.stderr.flush()


def finish_solve(frame: dict[str, Any]) -> None:
    global _active_req
    # 终帧可见后调用方可能立即派发下一请求。释放后旧线程不再改写任何请求状态。
    with _state_lock:
        _active_req = None
    emit(frame)


def run_solve(req: dict[str, Any]) -> None:
    req_id = str(req.get("reqId", ""))
    try:
        payload = req.get("payload") or {}
        ir = payload.get("problemIr")
        if not isinstance(ir, dict):
            raise ValueError("payload.problemIr 必须是对象")
        template = (ir.get("problem") or {}).get("template")
        if template == "linear_mpc_quadratic@1":
            result = solve_linear_mpc(ir, _cancel.is_set)
        elif template == "steady_response@1":
            result = solve_steady_response(ir, _cancel.is_set)
        else:
            result = {"status": "unsupported", "message": f"unsupported template: {template}"}
        if not check_finite(result):
            result = {"status": "numerical_error", "message": "solver produced NaN/Inf"}
        frame = {
            "protocolVersion": PROTOCOL_VERSION,
            "reqId": req_id,
            "ok": True,
            "result": result,
            "diag": {"backend": result.get("backend"), "iterations": result.get("iterations")},
        }
    except Exception as exc:  # noqa: BLE001 - 协议层必须把任何异常变成 error 帧
        log(traceback.format_exc())
        frame = {
            "protocolVersion": PROTOCOL_VERSION,
            "reqId": req_id,
            "ok": False,
            "error": {"code": "SOLVER_ERROR", "message": str(exc)},
        }
    finish_solve(frame)


def handle(req: dict[str, Any]) -> None:
    global _active_req
    op = req.get("op")
    req_id = str(req.get("reqId", ""))
    if req.get("protocolVersion") != PROTOCOL_VERSION:
        emit({"protocolVersion": PROTOCOL_VERSION, "reqId": req_id, "ok": False, "error": {"code": "PROTOCOL_MISMATCH", "message": "protocolVersion must be 1"}})
        return
    if op == "ping":
        with _state_lock:
            busy = _active_req is not None
        emit({"protocolVersion": PROTOCOL_VERSION, "reqId": req_id, "ok": True, "result": {"pong": True, "busy": busy}})
        return
    if op == "cancel":
        target = (req.get("payload") or {}).get("reqId") or req_id
        with _state_lock:
            matched = _active_req == target
            if matched:
                _cancel.set()
        emit({"protocolVersion": PROTOCOL_VERSION, "reqId": req_id, "ok": True, "result": {"cancelled": matched, "target": target}})
        return
    if op == "solve":
        with _state_lock:
            busy = _active_req is not None
            if not busy:
                # 在调度前登记请求，避免线程启动前收到的取消被覆盖。
                _cancel.clear()
                _active_req = req_id
        if busy:
            emit({"protocolVersion": PROTOCOL_VERSION, "reqId": req_id, "ok": False, "error": {"code": "SOLVER_BUSY", "message": "worker 正在执行另一个 solve"}})
            return
        try:
            threading.Thread(target=run_solve, args=(req,), daemon=True).start()
        except RuntimeError as exc:
            finish_solve({"protocolVersion": PROTOCOL_VERSION, "reqId": req_id, "ok": False,
                          "error": {"code": "SOLVER_ERROR", "message": str(exc)}})
        return
    emit({"protocolVersion": PROTOCOL_VERSION, "reqId": req_id, "ok": False, "error": {"code": "UNKNOWN_OP", "message": f"unknown op: {op}"}})


def serve() -> None:
    emit({"protocolVersion": PROTOCOL_VERSION, "type": "ready", "diag": {"pid": os.getpid(), "python": sys.version.split()[0]}})
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception:
            emit({"protocolVersion": PROTOCOL_VERSION, "reqId": "", "ok": False, "error": {"code": "BAD_JSON", "message": "invalid JSON frame"}})
            continue
        handle(req)


def main() -> None:
    global _protocol_out
    # OSQP 求解期间会临时将整个进程的 fd 1 指向空设备。在线程启动前复制管道，
    # 让主线程的 ping/cancel 回执始终能送达；直接导入 handle 时仍使用 sys.stdout。
    with os.fdopen(os.dup(1), "w", encoding="utf-8", newline="\n") as stream:
        _protocol_out = stream
        try:
            serve()
        finally:
            with _emit_lock:
                _protocol_out = None


if __name__ == "__main__":
    main()
