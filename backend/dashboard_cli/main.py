import argparse
from datetime import UTC, datetime
import sys
import warnings
from functools import partial
from getpass import GetPassWarning, getpass
from pathlib import Path
from typing import NoReturn

from dotenv import load_dotenv
from sqlalchemy import Engine
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

from dao.user_dao import UserDAO
from dao.user_session_dao import UserSessionDAO
from dao.verification_code_dao import VerificationCodeDAO
from core.logging import configure_logging, get_logger
from db.session import create_database_engine
from i18n import LocalizedError, Translator, get_translator
from models.system_config import (
    SystemAppConfig,
    SystemGitHubConfig,
    SystemSmtpConfig,
    SystemSyncConfig,
)
from models.system_setting import SystemSetting
from models.user import User
from models.user_session import UserSession
from models.verification_code import VerificationCode
from service.user_service import UserService


class _HelpFormatter(argparse.HelpFormatter):
    def __init__(self, prog: str, translate: Translator):
        super().__init__(prog)
        self.translate = translate

    def add_usage(self, usage, actions, groups, prefix=None):
        super().add_usage(usage, actions, groups, prefix=f"{self.translate('cli.usage')}: ")


class _ArgumentParser(argparse.ArgumentParser):
    def __init__(self, *, translate: Translator, **kwargs):
        super().__init__(
            **kwargs,
            add_help=False,
            formatter_class=partial(_HelpFormatter, translate=translate),
        )
        self.translate = translate
        options = self.add_argument_group(translate("cli.options"))
        options.add_argument("-h", "--help", action="help", help=translate("cli.help_option"))

    def error(self, _message: str) -> NoReturn:
        self.print_usage(sys.stderr)
        self.exit(2, f"{self.prog}: {self.translate('cli.invalid_arguments')}\n")


def _init_db(engine: Engine, translate: Translator, *, reset: bool = False) -> None:
    tables = [
        User.__table__,
        UserSession.__table__,
        VerificationCode.__table__,
        SystemSetting.__table__,
        SystemAppConfig.__table__,
        SystemGitHubConfig.__table__,
        SystemSyncConfig.__table__,
        SystemSmtpConfig.__table__,
    ]
    with engine.begin() as connection:
        if reset:
            User.metadata.drop_all(connection, tables=tables)
        User.metadata.create_all(connection, tables=tables)
    print(translate("cli.db_initialized"))


def _create_admin(engine: Engine, translate: Translator) -> None:
    with Session(engine) as session:
        if UserService(UserDAO(session)).admin_exists():
            print(translate("cli.admin_exists"))
            return

    username = input(translate("cli.username_prompt"))
    with warnings.catch_warnings():
        warnings.simplefilter("error", GetPassWarning)
        password = getpass(translate("cli.password_prompt"))
        if password != getpass(translate("cli.confirm_password_prompt")):
            raise LocalizedError("auth.password_mismatch")

    with Session(engine) as session, session.begin():
        created = UserService(UserDAO(session)).create_initial_admin(username, password)
    print(translate("cli.admin_created" if created else "cli.admin_exists"))


def _cleanup_auth(engine: Engine, translate: Translator) -> None:
    now = datetime.now(UTC)
    with Session(engine) as session, session.begin():
        deleted_sessions = UserSessionDAO(session).delete_expired(now)
        deleted_codes = VerificationCodeDAO(session).delete_expired(now)
    print(
        translate(
            "cli.cleanup_auth_done",
            sessions=deleted_sessions,
            codes=deleted_codes,
        )
    )


def main(argv: list[str] | None = None) -> int:
    load_dotenv(Path(__file__).resolve().parent.parent / ".env", override=False)
    translate = get_translator()
    parser = _ArgumentParser(
        prog="vllm-dashboard", description=translate("cli.description"), translate=translate
    )
    commands = parser.add_subparsers(
        dest="command",
        required=True,
        title=translate("cli.commands"),
        parser_class=partial(_ArgumentParser, translate=translate),
    )
    init_db_desc = translate("cli.init_db_help")
    init_db_parser = commands.add_parser("init-db", help=init_db_desc, description=init_db_desc)
    init_db_parser.add_argument(
        "--reset",
        action="store_true",
        help=translate("cli.init_db_reset_help"),
    )
    create_admin_desc = translate("cli.create_admin_help")
    commands.add_parser("create-admin", help=create_admin_desc, description=create_admin_desc)
    cleanup_desc = translate("cli.cleanup_auth_help")
    commands.add_parser("cleanup-auth", help=cleanup_desc, description=cleanup_desc)
    args = parser.parse_args(argv)
    configure_logging()
    logger = get_logger(__name__)

    try:
        engine = create_database_engine()
        try:
            if args.command == "init-db":
                _init_db(engine, translate, reset=args.reset)
            elif args.command == "cleanup-auth":
                _cleanup_auth(engine, translate)
            else:
                _create_admin(engine, translate)
        finally:
            engine.dispose()
    except (KeyboardInterrupt, EOFError):
        print(translate("cli.cancelled"), file=sys.stderr)
        return 130
    except GetPassWarning:
        print(translate("cli.interactive_required"), file=sys.stderr)
    except LocalizedError as error:
        logger.warning("cli.command.failed", command=args.command, error_code=error.key)
        print(translate(error.key, **error.params), file=sys.stderr)
    except SQLAlchemyError as error:
        sqlstate = getattr(getattr(error, "orig", None), "sqlstate", None)
        if sqlstate == "42P01" and args.command == "create-admin":
            key = "db.not_initialized"
        elif isinstance(error, IntegrityError) and sqlstate == "23505":
            key = "auth.username_taken"
        else:
            key = "db.operation_failed"
        logger.error("cli.command.failed", command=args.command, error_code=key)
        print(translate(key), file=sys.stderr)
    else:
        logger.info("cli.command.completed", command=args.command)
        return 0
    return 1
