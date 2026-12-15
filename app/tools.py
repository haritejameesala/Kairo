import ast
import operator
from datetime import UTC, datetime

_ALLOWED = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.Pow: operator.pow,
    ast.Mod: operator.mod,
    ast.USub: operator.neg,
    ast.UAdd: operator.pos,
}


def _eval_node(node: ast.AST) -> float:
    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
        return node.value
    if isinstance(node, ast.UnaryOp) and type(node.op) in _ALLOWED:
        return _ALLOWED[type(node.op)](_eval_node(node.operand))
    if isinstance(node, ast.BinOp) and type(node.op) in _ALLOWED:
        left, right = _eval_node(node.left), _eval_node(node.right)
        if isinstance(node.op, ast.Pow) and abs(right) > 8:
            raise ValueError("Exponent too large")
        return _ALLOWED[type(node.op)](left, right)
    raise ValueError("Only basic arithmetic is allowed")


def calculator(expression: str) -> str:
    if len(expression) > 100:
        raise ValueError("Expression too long")
    return str(_eval_node(ast.parse(expression, mode="eval").body))


def current_time() -> str:
    return datetime.now(UTC).isoformat()


TOOL_SCHEMAS = [
    {
        "type": "function",
        "function": {
            "name": "calculator",
            "description": "Evaluate basic arithmetic. No variables or code execution.",
            "parameters": {
                "type": "object",
                "properties": {"expression": {"type": "string"}},
                "required": ["expression"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "current_time",
            "description": "Return the current UTC time.",
            "parameters": {"type": "object", "properties": {}, "required": []},
        },
    },
]


def execute_tool(name: str, arguments: dict) -> str:
    if name == "calculator":
        return calculator(arguments["expression"])
    if name == "current_time":
        return current_time()
    raise ValueError("Tool is not registered")
