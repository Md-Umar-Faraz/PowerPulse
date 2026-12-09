"""Explicit, secure CLI to bootstrap the first administrator account.

Never hardcodes credentials. Reads password interactively via getpass or from
an explicit environment variable named by --password-env.

Usage:
    python -m app.db.create_admin --email admin@powerpulse.local --full-name "System Admin"
    python -m app.db.create_admin --email admin@powerpulse.local --full-name "System Admin" --password-env ADMIN_PASSWORD
"""

from __future__ import annotations

import argparse
import getpass
import os
import sys

from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.security import hash_password
from app.db.models import User
from app.db.session import create_db_engine
from app.schemas.auth import _normalize_email


def bootstrap_admin(
    *,
    email: str,
    full_name: str,
    password: str,
    target_engine: Engine | None = None,
) -> User:
    """Create or promote an administrator account with an Argon2id password hash."""
    normalized_email = _normalize_email(email)
    cleaned_name = full_name.strip()
    if len(cleaned_name) < 2:
        raise ValueError("Full name must be at least 2 characters.")
    if len(password) < 8 or not any(c.isalpha() for c in password) or not any(c.isdigit() for c in password):
        raise ValueError("Admin password must be at least 8 characters and include letters and numbers.")

    resolved_engine = target_engine or create_db_engine(get_settings().DATABASE_URL)

    with Session(resolved_engine) as session:
        user = session.scalar(select(User).where(User.email == normalized_email))
        if user is None:
            user = User(
                email=normalized_email,
                full_name=cleaned_name,
                hashed_password=hash_password(password),
                role="admin",
                is_active=True,
            )
            session.add(user)
        else:
            user.full_name = cleaned_name
            user.hashed_password = hash_password(password)
            user.role = "admin"
            user.is_active = True

        session.commit()
        session.refresh(user)
        return user


def main() -> None:
    parser = argparse.ArgumentParser(description="Bootstrap an administrator account for PowerPulse.")
    parser.add_argument("--email", required=True, help="Administrator email address.")
    parser.add_argument("--full-name", required=True, help="Administrator display name.")
    parser.add_argument(
        "--password-env",
        help="Optional environment variable name holding the password (otherwise prompted securely).",
    )
    args = parser.parse_args()

    if args.password_env:
        password = os.getenv(args.password_env, "")
        if not password:
            print(f"ERROR: Environment variable '{args.password_env}' is empty or unset.", file=sys.stderr)
            sys.exit(1)
    else:
        pw1 = getpass.getpass("Admin password (min 8 chars, letters + numbers): ")
        pw2 = getpass.getpass("Confirm admin password: ")
        if pw1 != pw2:
            print("ERROR: Passwords do not match.", file=sys.stderr)
            sys.exit(1)
        password = pw1

    admin_user = bootstrap_admin(email=args.email, full_name=args.full_name, password=password)
    print(f"Administrator account ready: email={admin_user.email}, role={admin_user.role}, id={admin_user.id}")


if __name__ == "__main__":
    main()
