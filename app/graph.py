import json
import uuid
from typing import TypedDict
from langgraph.graph import StateGraph, START, END
from app.providers import ModelConfig, complete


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
            system = "You are the Kairo Research Agent. Provide structured analysis, explain assumptions, and never claim access to tools or live web data you do not have."
        else:
            system = "You are the Kairo General Agent. Be concise, helpful and transparent about uncertainty."
        answer = await complete(config, [{"role": "system", "content": system}, {"role": "user", "content": state["message"]}], max_tokens=1400)
        return {"response": answer}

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
