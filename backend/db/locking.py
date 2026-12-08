from sqlalchemy import Table, text
from sqlalchemy.orm import Session


def lock_table_for_write(session: Session, table: Table) -> None:
    """Block concurrent writes to this PostgreSQL table until the transaction ends.

    WARNING: Intended ONLY for offline/CLI initialization (e.g., create-admin).
    Online API routes should use row-level locks (`with_for_update()`) or
    advisory locks (`try_advisory_xact_lock`) instead of table locks.
    """
    connection = session.connection(bind_arguments={"clause": table})
    table_name = connection.dialect.identifier_preparer.format_table(table)
    connection.exec_driver_sql(f"LOCK TABLE {table_name} IN SHARE ROW EXCLUSIVE MODE")


def try_advisory_xact_lock(session: Session, lock_key: str) -> bool:
    """Acquire a non-blocking PostgreSQL transaction-scoped advisory lock.

    Automatically released when the current transaction commits or rolls back.
    Returns True if acquired, False if another transaction currently holds it.
    Ideal for preventing duplicate background/sync jobs without locking tables.
    """
    acquired = session.scalar(
        text("SELECT pg_try_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": lock_key},
    )
    return bool(acquired)
