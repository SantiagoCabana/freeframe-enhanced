from unittest.mock import patch

from celery.signals import worker_process_init

from apps.api.database import engine
from apps.api.tasks import celery_app as celery_app_module


def test_worker_child_replaces_inherited_pool_without_closing_parent_connections():
    handler = celery_app_module._reset_db_pool_after_fork
    assert handler in [ref() for _, ref in worker_process_init.receivers]
    with patch.object(engine, "dispose") as dispose:
        worker_process_init.send(sender=None)
    dispose.assert_called_once_with(close=False)
