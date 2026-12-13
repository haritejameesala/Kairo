import uuid


def composio_user_id_for_student(student_id: int) -> str:
    """Return a deterministic Composio identity derived only from KAIRO's user ID."""
    return str(uuid.uuid5(uuid.NAMESPACE_URL, f"kairo:student:{student_id}"))
