"""Anthropic Messages API adapter."""

from __future__ import annotations

import copy
import logging
from typing import Any

from app.llm.base import ProtocolAdapter, sdk_endpoint_kwargs
from app.llm.common import (
    StreamAccumulator,
    StreamProgress,
    UpstreamStreamError,
    anthropic_usage_parts,
    error_text,
    estimate_completion_tokens,
    is_status_error,
    status_code_of,
)
from app.llm.messages import (
    call_parts,
    arguments_to_dict,
    private_of,
    repair_tool_pairs,
    safe_tool_id,
    text_of,
    tool_function_spec,
)
from app.llm.types import LLMResponse, StreamCallback, Target, ToolCallData

try:  # optional at import time; a clear error is raised when a client is needed
    from anthropic import AsyncAnthropic
except ImportError:  # pragma: no cover
    AsyncAnthropic = None  # type: ignore[assignment,misc]

logger = logging.getLogger(__name__)

DEFAULT_ANTHROPIC_BASE_URL = "https://api.anthropic.com"
#: Reasoning depths the Messages API takes as ``output_config.effort`` (adaptive thinking).
EFFORT_LEVELS = ("low", "medium", "high", "xhigh", "max")
DEFAULT_EFFORT = "high"
#: Legacy thinking budget (tokens) per reasoning depth: only for an upstream that rejects adaptive thinking
#: (an older model, or a gateway that speaks the older Messages API).
THINKING_BUDGETS = {"low": 1024, "medium": 2048, "high": 4096, "xhigh": 8192}
#: Head-room kept for the visible answer on top of the thinking budget.
ANSWER_HEADROOM = 1024
EMPTY_TEXT = "（空）"
_RETRYABLE_ERROR_TYPES = {"overloaded_error", "api_error", "rate_limit_error", "timeout_error"}
_STOP_REASONS = {"end_turn": "stop", "stop_sequence": "stop", "tool_use": "tool_calls", "max_tokens": "length"}
_THINKING_TYPES = ("thinking", "redacted_thinking")


def normalize_base_url(base_url: str) -> str:
    """Anthropic SDK base URL: no trailing slash and no ``/v1`` (the SDK adds it)."""
    url = (base_url or "").strip().rstrip("/") or DEFAULT_ANTHROPIC_BASE_URL
    if url.endswith("/v1"):
        url = url[: -len("/v1")].rstrip("/")
    return url or DEFAULT_ANTHROPIC_BASE_URL


def thinking_budget(depth: str) -> int:
    return THINKING_BUDGETS.get(depth, THINKING_BUDGETS["xhigh" if depth == "max" else "high"])


def effort_of(depth: str) -> str:
    return depth if depth in EFFORT_LEVELS else DEFAULT_EFFORT


def _push(out: list[dict[str, Any]], role: str, blocks: list[dict[str, Any]]) -> None:
    if not blocks:
        return
    if out and out[-1]["role"] == role:
        out[-1]["content"].extend(blocks)
    else:
        out.append({"role": role, "content": list(blocks)})


def _has_real_user_content(message: dict[str, Any]) -> bool:
    return message["role"] == "user" and any(b.get("type") != "tool_result" for b in message["content"])


def thinking_resumable(messages: list[dict[str, Any]]) -> bool:
    """Can extended thinking stay on? Tool-use turns of the current loop need signed thinking."""
    start = 0
    for idx, message in enumerate(messages):
        if _has_real_user_content(message):
            start = idx
    for message in messages[start + 1 :]:
        if message["role"] != "assistant":
            continue
        blocks = message["content"]
        if any(b.get("type") == "tool_use" for b in blocks):
            if not blocks or blocks[0].get("type") not in _THINKING_TYPES:
                return False
    return True


def strip_thinking_blocks(messages: list[dict[str, Any]]) -> None:
    for message in messages:
        if message["role"] == "assistant":
            message["content"] = [
                b for b in message["content"] if b.get("type") not in _THINKING_TYPES
            ]
    messages[:] = [m for m in messages if m["content"]]


def _has_thinking_blocks(messages: list[dict[str, Any]]) -> bool:
    return any(
        b.get("type") in _THINKING_TYPES for m in messages if m["role"] == "assistant" for b in m["content"]
    )


class AnthropicMessagesAdapter(ProtocolAdapter):
    protocol = "anthropic_messages"
    optional_params = ("thinking",)
    rejection_markers = ("thinking", "budget_tokens")
    #: What a 400 of an upstream that does not know adaptive thinking / effort talks about.
    adaptive_rejection_markers = ("adaptive", "output_config", "effort", "display", "thinking")

    def create_client(self, target: Target, timeout: float) -> Any:
        if AsyncAnthropic is None:
            raise RuntimeError("未安装 anthropic 依赖，无法使用 Anthropic Messages 协议。")
        return AsyncAnthropic(
            api_key=target.api_key or "missing-api-key",
            timeout=timeout,
            max_retries=0,
            **sdk_endpoint_kwargs(target, normalize_base_url(target.base_url)),
        )

    # ------------------------------------------------------------- conversion
    def convert_messages(
        self, target: Target, messages: list[dict[str, Any]], *, with_thinking: bool
    ) -> tuple[str, list[dict[str, Any]]]:
        """Canonical messages -> ``(system, anthropic_messages)``."""
        messages = repair_tool_pairs(messages)
        system_parts: list[str] = []
        out: list[dict[str, Any]] = []
        leading = True
        for message in messages:
            role = message.get("role")
            if role == "system":
                text = text_of(message.get("content"))
                if leading:
                    if text:
                        system_parts.append(text)
                elif text:
                    _push(out, "user", [{"type": "text", "text": text}])
                continue
            leading = False
            if role == "user":
                _push(out, "user", [{"type": "text", "text": text_of(message.get("content")) or EMPTY_TEXT}])
            elif role == "assistant":
                blocks: list[dict[str, Any]] = []
                private = private_of(message)
                if with_thinking and target.private_matches(private):
                    for block in private.get("blocks") or []:
                        if isinstance(block, dict) and block.get("type") in _THINKING_TYPES:
                            blocks.append(copy.deepcopy(block))
                text = text_of(message.get("content"))
                if text.strip():
                    blocks.append({"type": "text", "text": text})
                for call in message.get("tool_calls") or []:
                    call_id, name, arguments = call_parts(call)
                    blocks.append(
                        {
                            "type": "tool_use",
                            "id": safe_tool_id(call_id),
                            "name": name,
                            "input": arguments_to_dict(arguments),
                        }
                    )
                _push(out, "assistant", blocks)
            elif role == "tool":
                _push(
                    out,
                    "user",
                    [
                        {
                            "type": "tool_result",
                            "tool_use_id": safe_tool_id(str(message.get("tool_call_id") or "")),
                            "content": text_of(message.get("content")) or EMPTY_TEXT,
                        }
                    ],
                )
        # Messages must start with a user turn and end with one (no assistant prefill).
        if not out or out[0]["role"] != "user":
            out.insert(0, {"role": "user", "content": [{"type": "text", "text": "（对局继续）"}]})
        if out[-1]["role"] != "user":
            out.append({"role": "user", "content": [{"type": "text", "text": "请继续。"}]})
        # tool_result blocks must come first inside a user turn
        for message in out:
            if message["role"] == "user":
                message["content"].sort(key=lambda b: 0 if b.get("type") == "tool_result" else 1)
        return "\n\n".join(system_parts), out

    def build_request(
        self,
        target: Target,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None,
        *,
        max_tokens: int,
        temperature: float | None,
    ) -> dict[str, Any]:
        # Thinking blocks are handed back exactly as they came (the API drops what a model cannot read): the
        # current models check that the history before a block is unchanged, so nothing is stripped here.
        system, converted = self.convert_messages(target, messages, with_thinking=True)

        request: dict[str, Any] = {
            "model": target.model_id,
            "messages": converted,
            "max_tokens": int(max_tokens),
            "stream": True,
        }
        if system:
            request["system"] = system
        if tools:
            request["tools"] = [self._tool(t) for t in tools]
            request["tool_choice"] = {"type": "auto"}
        if target.thinking_enabled and target.reasoning_depth:
            # Adaptive thinking: the depth is an effort level, and the summary of the reasoning is asked for
            # (the default of the current models is to return thinking blocks with no text).
            request["thinking"] = {"type": "adaptive", "display": "summarized"}
            request["output_config"] = {"effort": effort_of(target.reasoning_depth)}
        # ``temperature`` is never sent: the current models reject it, and the older ones do not need it.
        add_cache_breakpoints(request)
        return request

    @staticmethod
    def _tool(tool: dict[str, Any]) -> dict[str, Any]:
        name, description, schema = tool_function_spec(tool)
        spec: dict[str, Any] = {"name": name, "input_schema": schema}
        if description:
            spec["description"] = description
        return spec

    def downgrade(self, exc: BaseException, request: dict[str, Any]) -> bool:
        """Adapt ``request`` to an upstream that rejected it with a 400/422; True if it changed.

        * a thinking block the upstream no longer accepts (its history changed): the blocks are removed once;
        * adaptive thinking / effort unknown to the upstream: the older ``budget_tokens`` form;
        * that form rejected too: no thinking parameter at all;
        * ``cache_control`` unknown: no prompt-cache breakpoints.
        """
        if not is_status_error(exc) or status_code_of(exc) not in (400, 422):
            return False
        text = error_text(exc)
        thinking = request.get("thinking")
        mode = thinking.get("type") if isinstance(thinking, dict) else ""
        if "signature" in text and _has_thinking_blocks(request["messages"]):
            logger.warning("Upstream rejected a replayed thinking block; retrying without thinking blocks.")
            self._drop_thinking_blocks(request)
            return True
        if mode == "adaptive" and any(marker in text for marker in self.adaptive_rejection_markers):
            logger.warning("Upstream rejected adaptive thinking; retrying with a thinking budget.")
            effort = str((request.pop("output_config", None) or {}).get("effort") or DEFAULT_EFFORT)
            if thinking_resumable(request["messages"]):
                budget = thinking_budget(effort)
                request["thinking"] = {"type": "enabled", "budget_tokens": budget}
                # max_tokens must exceed the thinking budget (and leave room for the answer)
                request["max_tokens"] = max(int(request["max_tokens"]), budget + ANSWER_HEADROOM)
            else:
                # a tool-use turn of the current loop has no signed thinking: the older form cannot continue it
                request.pop("thinking", None)
                self._drop_thinking_blocks(request)
            return True
        if mode == "enabled" and super().downgrade(exc, request):
            self._drop_thinking_blocks(request)
            return True
        if _rejects_cache_control(exc) and strip_cache_control(request):
            logger.warning("Upstream rejected cache_control; retrying without prompt-cache breakpoints.")
            return True  # thinking blocks are untouched: only the cache markers were removed
        return False

    @staticmethod
    def _drop_thinking_blocks(request: dict[str, Any]) -> None:
        strip_thinking_blocks(request["messages"])
        if not request["messages"] or request["messages"][0]["role"] != "user":
            request["messages"].insert(0, {"role": "user", "content": [{"type": "text", "text": "（对局继续）"}]})

    # ---------------------------------------------------------------- streaming
    async def consume(
        self,
        client: Any,
        request: dict[str, Any],
        on_chunk: StreamCallback | None,
        progress: StreamProgress | None,
    ) -> LLMResponse:
        acc = StreamAccumulator()
        calls: dict[int, ToolCallData] = {}
        arg_parts: dict[int, list[str]] = {}
        thinking_blocks: dict[int, dict[str, Any]] = {}
        thinking_order: list[int] = []
        input_tokens = 0  # fresh input (excludes the cache counters)
        cache_read_tokens = 0
        cache_write_tokens = 0
        output_tokens = 0
        stop_reason = ""
        refusal_category = ""

        def mark() -> None:
            if progress is not None:
                progress.emitted = True

        async def emit() -> None:
            if on_chunk:
                thought, content = acc.snapshot()
                await on_chunk(thought, content)

        stream = await client.messages.create(**request)
        async for event in stream:
            etype = getattr(event, "type", "") or ""
            if etype == "message_start":
                usage = getattr(getattr(event, "message", None), "usage", None)
                fresh, c_read, c_write = anthropic_usage_parts(usage)
                input_tokens = fresh or input_tokens
                cache_read_tokens = c_read or cache_read_tokens
                cache_write_tokens = c_write or cache_write_tokens
                output_tokens = int(getattr(usage, "output_tokens", 0) or 0) or output_tokens
            elif etype == "content_block_start":
                idx = int(getattr(event, "index", 0) or 0)
                block = getattr(event, "content_block", None)
                btype = getattr(block, "type", "")
                if btype == "tool_use":
                    calls[idx] = ToolCallData(
                        id=str(getattr(block, "id", "") or f"call_{idx}"),
                        name=str(getattr(block, "name", "") or ""),
                        arguments_json="",
                    )
                    arg_parts[idx] = []
                    mark()
                elif btype == "thinking":
                    if thinking_order and acc.native:
                        acc.add_thought("\n\n")
                    thinking_blocks[idx] = {"type": "thinking", "thinking": "", "signature": ""}
                    thinking_order.append(idx)
                    first = str(getattr(block, "thinking", "") or "")
                    if first:
                        thinking_blocks[idx]["thinking"] += first
                        acc.add_thought(first)
                        mark()
                        await emit()
                elif btype == "redacted_thinking":
                    thinking_blocks[idx] = {
                        "type": "redacted_thinking",
                        "data": str(getattr(block, "data", "") or ""),
                    }
                    thinking_order.append(idx)
                elif btype == "text":
                    first = str(getattr(block, "text", "") or "")
                    if first:
                        acc.add_content(first)
                        mark()
                        await emit()
            elif etype == "content_block_delta":
                idx = int(getattr(event, "index", 0) or 0)
                delta = getattr(event, "delta", None)
                dtype = getattr(delta, "type", "")
                if dtype == "text_delta":
                    acc.add_content(str(getattr(delta, "text", "") or ""))
                    mark()
                    await emit()
                elif dtype == "thinking_delta":
                    piece = str(getattr(delta, "thinking", "") or "")
                    if idx in thinking_blocks:
                        thinking_blocks[idx]["thinking"] += piece
                    acc.add_thought(piece)
                    mark()
                    await emit()
                elif dtype == "signature_delta":
                    if idx in thinking_blocks:
                        thinking_blocks[idx]["signature"] += str(getattr(delta, "signature", "") or "")
                elif dtype == "input_json_delta":
                    if idx in arg_parts:
                        arg_parts[idx].append(str(getattr(delta, "partial_json", "") or ""))
                        mark()
            elif etype == "message_delta":
                delta = getattr(event, "delta", None)
                reason = getattr(delta, "stop_reason", None)
                if reason:
                    stop_reason = str(reason)
                    details = getattr(delta, "stop_details", None)
                    refusal_category = str(getattr(details, "category", "") or "")
                usage = getattr(event, "usage", None)
                out = int(getattr(usage, "output_tokens", 0) or 0)
                if out:
                    output_tokens = out
                fresh, c_read, c_write = anthropic_usage_parts(usage)
                input_tokens = fresh or input_tokens
                cache_read_tokens = c_read or cache_read_tokens
                cache_write_tokens = c_write or cache_write_tokens
            elif etype == "error":
                err = getattr(event, "error", None)
                err_type = str(getattr(err, "type", "") or "")
                raise UpstreamStreamError(
                    f"上游流式错误（{err_type or 'unknown'}）",
                    retryable=err_type in _RETRYABLE_ERROR_TYPES,
                )

        if stop_reason == "refusal":
            # The model declined (a safety classifier): there is no usable answer, and a repeat gives the same.
            raise UpstreamStreamError(
                f"模型拒绝了这次请求（refusal{'：' + refusal_category if refusal_category else ''}）",
                retryable=False,
            )
        for idx, parts in arg_parts.items():
            calls[idx].arguments_json = "".join(parts)
        thought, content, _ = acc.final()
        blocks = [
            thinking_blocks[i]
            for i in thinking_order
            if thinking_blocks[i]["type"] == "redacted_thinking" or thinking_blocks[i].get("signature")
        ]
        resp = LLMResponse(
            thought=thought,
            content=content,
            tool_calls=[calls[k] for k in sorted(calls)],
            prompt_tokens=input_tokens,
            completion_tokens=output_tokens,
            cache_read_tokens=cache_read_tokens,
            cache_write_tokens=cache_write_tokens,
            finish_reason=_STOP_REASONS.get(stop_reason, stop_reason),
            provider_private={"blocks": blocks} if blocks else {},
        )
        if resp.prompt_tokens <= 0 and resp.cache_read_tokens <= 0 and resp.cache_write_tokens <= 0:
            resp.prompt_tokens = self.estimate_prompt_tokens(request)
        if resp.completion_tokens <= 0:
            resp.completion_tokens = estimate_completion_tokens(resp)
        return resp


def _prompt_tokens(usage: Any) -> int:
    """Total input tokens of a call: fresh input plus cache writes and reads."""
    return sum(anthropic_usage_parts(usage))


_CACHE_MARK = {"type": "ephemeral"}


def _rejects_cache_control(exc: BaseException) -> bool:
    from app.llm.common import error_text, is_status_error, status_code_of

    return is_status_error(exc) and status_code_of(exc) in (400, 422) and "cache_control" in error_text(exc)


def strip_cache_control(request: dict[str, Any]) -> bool:
    """Remove every ``cache_control`` marker from ``request`` (an upstream that does not know them)."""
    found = False

    def walk(node: Any) -> None:
        nonlocal found
        if isinstance(node, dict):
            if "cache_control" in node:
                del node["cache_control"]
                found = True
            for value in node.values():
                walk(value)
        elif isinstance(node, list):
            for item in node:
                walk(item)

    walk(request)
    return found


def add_cache_breakpoints(request: dict[str, Any]) -> None:
    """Mark the stable prefix of an Anthropic request for prompt caching (v0.12.1).

    Three of the four allowed breakpoints: the system prompt, the last tool and the last block of the
    last message.  With the append-only conversation of the runtime, every call then reads the previous
    call's prefix from the cache and only pays full price for what was appended.
    """
    system = request.get("system")
    if isinstance(system, str) and system:
        request["system"] = [{"type": "text", "text": system, "cache_control": dict(_CACHE_MARK)}]
    tools = request.get("tools")
    if isinstance(tools, list) and tools and isinstance(tools[-1], dict):
        tools[-1] = {**tools[-1], "cache_control": dict(_CACHE_MARK)}
    messages = request.get("messages")
    if isinstance(messages, list) and messages:
        last = messages[-1]
        content = last.get("content") if isinstance(last, dict) else None
        if isinstance(content, str) and content:
            last["content"] = [{"type": "text", "text": content, "cache_control": dict(_CACHE_MARK)}]
        elif isinstance(content, list) and content and isinstance(content[-1], dict):
            if content[-1].get("type") not in ("thinking", "redacted_thinking"):
                content[-1] = {**content[-1], "cache_control": dict(_CACHE_MARK)}
