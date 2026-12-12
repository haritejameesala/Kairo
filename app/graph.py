import json
import uuid
from typing import TypedDict
import litellm
from langgraph.graph import StateGraph, START, END
from app.providers import ModelConfig, complete, litellm_model
from app.tools import TOOL_SCHEMAS, execute_tool


class AgentState(TypedDict, total=False):
    message: str
    selected_agent: str
    response: str


async def build_graph(config: ModelConfig):
    async def supervisor(state: AgentState) -> dict:
        messages = [
            {"role": "system", "content": 'Route to exactly one specialist. Return JSON only: {"agent":"researcher"} for analysis, explanations or planning; {"agent":"general"} for greetings and simple requests.'},
            {"role": "user", "content": state["message"]},
        ]
        raw = await complete(config, messages, max_tokens=80, temperature=0)
        try:
            selected = json.loads(raw).get("agent", "general")
        except (ValueError, AttributeError):
            selected = "general"
        return {"selected_agent": selected if selected in {"researcher", "general"} else "general"}

    async def specialist(state: AgentState) -> dict:
        if state.get("selected_agent") == "researcher":
            system = "You are the Kairo Research Agent. Provide structured analysis and explain assumptions. Use available tools for arithmetic or current UTC time. Never claim live web access."
        else:
            system = "You are the Kairo General Agent. Be concise and helpful. Use available tools when needed."
        messages = [{"role": "system", "content": system}, {"role": "user", "content": state["message"]}]
        model_args = {"model": litellm_model(config.provider, config.model), "api_key": config.api_key, "messages": messages, "tools": TOOL_SCHEMAS, "tool_choice": "auto", "max_tokens": 1400}
        if config.api_base:
            model_args["api_base"] = config.api_base

        # Bound tool iterations to prevent runaway tool loops.
        for _ in range(3):
            response = await litellm.acompletion(**model_args)
            message = response.choices[0].message
            calls = getattr(message, "tool_calls", None)
            if not calls:
                return {"response": message.content or ""}
            messages.append(message.model_dump(exclude_none=True))
            for call in calls:
                name = call.function.name
                try:
                    args = json.loads(call.function.arguments or "{}")
                    output = execute_tool(name, args)
                except Exception as exc:
                    output = f"Tool error: {type(exc).__name__}"
                messages.append({"role": "tool", "tool_call_id": call.id, "name": name, "content": output})
        messages.append({"role": "system", "content": "Tool-call limit reached. Answer using the information already available."})
        final = await litellm.acompletion(**{**model_args, "messages": messages, "tools": []})
        return {"response": final.choices[0].message.content or ""}

    graph = StateGraph(AgentState)
    graph.add_node("supervisor", supervisor)
    graph.add_node("specialist", specialist)
    graph.add_edge(START, "supervisor")
    graph.add_edge("supervisor", "specialist")
    graph.add_edge("specialist", END)
    return graph.compile()


async def run_agent(config: ModelConfig, message: str, thread_id: str | None = None) -> dict:
    run_id = str(uuid.uuid4())
    graph = await build_graph(config)
    result = await graph.ainvoke({"message": message}, config={"configurable": {"thread_id": thread_id or run_id}})
    return {"run_id": run_id, "selected_agent": result.get("selected_agent", "general"), "response": result.get("response", ""), "provider": config.provider, "model": config.model}
