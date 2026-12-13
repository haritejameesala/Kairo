import uuid


def composio_user_id_for_student(student_id: int) -> str:
    """Stable namespace mapping; clients never choose this identifier."""
    return str(uuid.uuid5(uuid.NAMESPACE_URL, f"kairo:student:{student_id}"))
