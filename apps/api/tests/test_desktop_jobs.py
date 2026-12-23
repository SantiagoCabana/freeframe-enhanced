"""What the desktop app reports about its queue, and who gets to see it.

The conversion and upload of a video published from the desktop app happen on
the user's own machine. These endpoints are the only thing that makes that work
visible to the rest of the project, so the cases that matter are: a report
cannot reach a project the user may not publish into, a teammate who cannot
upload can still watch, and a job whose reports stopped must not keep showing a
progress bar as if it were advancing.
"""
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException

from apps.api.models.desktop_job import DesktopJob, DesktopJobPhase
from apps.api.models.project import ProjectRole
from apps.api.routers import desktop_jobs as jobs
from apps.api.schemas.desktop_job import DesktopJobBatch, DesktopJobReport


def report(project, client_job_id="job-1", phase=DesktopJobPhase.converting, **extra):
    return DesktopJobReport(
        client_job_id=client_job_id,
        project_id=project.id,
        label=extra.pop("label", "Clase 1.mp4"),
        phase=phase,
        **extra,
    )


def test_reporting_requires_the_right_to_publish(live_db, seed):
    """Announcing work in a project is as restricted as doing it.

    Without the editor role the upload itself would be rejected, so letting the
    report through would only be a way to write into a project one cannot write
    to.
    """
    owner = seed.user()
    outsider = seed.user()
    watcher = seed.user()
    project = seed.project(owner)
    seed.member(project, watcher, ProjectRole.reviewer)

    for person in (outsider, watcher):
        with pytest.raises(HTTPException) as exc:
            jobs.report_jobs(DesktopJobBatch(jobs=[report(project)]), live_db, person)
        assert exc.value.status_code == 403

    assert live_db.query(DesktopJob).count() == 0, "una petición rechazada no deja rastro"


def test_a_report_replaces_the_previous_queue(live_db, seed):
    """The desktop app sends its whole queue every time.

    A job it no longer mentions left the queue on that machine, so it stops
    being shown. Sending the complete list also means a report lost to a flaky
    network is corrected by the next one.
    """
    owner = seed.user()
    project = seed.project(owner)

    first = jobs.report_jobs(DesktopJobBatch(jobs=[
        report(project, "job-1", percent=10),
        report(project, "job-2", DesktopJobPhase.waiting),
    ]), live_db, owner)
    assert [j.label for j in first] == ["Clase 1.mp4", "Clase 1.mp4"]
    assert live_db.query(DesktopJob).count() == 2

    # Same job id: the row is updated, not duplicated.
    second = jobs.report_jobs(DesktopJobBatch(jobs=[
        report(project, "job-1", DesktopJobPhase.uploading, percent=80),
    ]), live_db, owner)
    assert len(second) == 1
    assert second[0].phase == DesktopJobPhase.uploading
    assert second[0].percent == 80
    assert live_db.query(DesktopJob).count() == 1, "lo que ya no está en la cola deja de mostrarse"


def test_a_report_never_touches_somebody_elses_work(live_db, seed):
    """Two people publishing into the same project see both, and neither's
    report clears the other's rows."""
    owner = seed.user()
    editor = seed.user()
    project = seed.project(owner)
    seed.member(project, editor, ProjectRole.editor)

    jobs.report_jobs(DesktopJobBatch(jobs=[report(project, "job-1")]), live_db, owner)
    jobs.report_jobs(DesktopJobBatch(jobs=[report(project, "job-1", label="Clase 2.mp4")]), live_db, editor)
    assert live_db.query(DesktopJob).count() == 2, "el mismo id de trabajo en dos equipos son dos filas"

    # An empty report clears only the sender's queue.
    jobs.report_jobs(DesktopJobBatch(jobs=[]), live_db, owner)
    remaining = live_db.query(DesktopJob).all()
    assert [row.user_id for row in remaining] == [editor.id]


def test_a_foreign_asset_is_not_linked(live_db, seed):
    """The row links to the video it produced. An asset from another project
    would put that link outside the project whose members can see it."""
    owner = seed.user()
    project = seed.project(owner)
    other = seed.project(owner, name="otro")
    foreign = seed.asset(other, owner)
    mine = seed.asset(project, owner)
    version, _ = seed.version(mine, owner)

    bad = jobs.report_jobs(DesktopJobBatch(jobs=[
        report(project, "job-1", asset_id=foreign.id, version_id=version.id),
    ]), live_db, owner)
    assert bad[0].asset_id is None and bad[0].version_id is None

    good = jobs.report_jobs(DesktopJobBatch(jobs=[
        report(project, "job-1", asset_id=mine.id, version_id=version.id),
    ]), live_db, owner)
    assert good[0].asset_id == mine.id and good[0].version_id == version.id


def folder_in(db, project, owner, name="Clases"):
    from apps.api.models.folder import Folder
    folder = Folder(project_id=project.id, name=name, created_by=owner.id)
    db.add(folder)
    db.flush()
    return folder


def test_everyone_in_the_project_can_watch(live_db, seed):
    """Knowing that a video is on its way is the point, so the members who
    cannot upload see it too. Somebody outside a private project does not."""
    owner = seed.user()
    watcher = seed.user()
    outsider = seed.user()
    project = seed.project(owner, name="CLASES")
    seed.member(project, watcher, ProjectRole.viewer)
    jobs.report_jobs(DesktopJobBatch(jobs=[report(project, "job-1")]), live_db, owner)

    seen = jobs.list_my_jobs(live_db, watcher)
    assert [row.label for row in seen] == ["Clase 1.mp4"]
    assert seen[0].user_name == owner.name, "se ve de quién es el trabajo"
    assert seen[0].project_name == "CLASES", "se ve a qué proyecto va"

    assert jobs.list_my_jobs(live_db, outsider) == [], "un proyecto privado ajeno no se asoma"


def test_a_public_project_is_watched_by_anyone(live_db, seed):
    owner = seed.user()
    stranger = seed.user()
    project = seed.project(owner, public=True)
    jobs.report_jobs(DesktopJobBatch(jobs=[report(project, "job-1")]), live_db, owner)
    assert [row.label for row in jobs.list_my_jobs(live_db, stranger)] == ["Clase 1.mp4"]


def test_the_row_says_where_the_video_is_going(live_db, seed):
    """The panel shows `Project › Folder`. A folder from another project is not
    linked, for the same reason a foreign asset is not."""
    owner = seed.user()
    project = seed.project(owner, name="CLASES")
    other = seed.project(owner, name="OTRO")
    folder = folder_in(live_db, project, owner, name="Módulo 1")
    foreign = folder_in(live_db, other, owner, name="Ajena")

    jobs.report_jobs(DesktopJobBatch(jobs=[
        report(project, "job-1", folder_id=folder.id),
        report(project, "job-2", folder_id=foreign.id),
    ]), live_db, owner)

    seen = jobs.list_my_jobs(live_db, owner)
    assert {(row.project_name, row.folder_id, row.folder_name) for row in seen} == {
        ("CLASES", folder.id, "Módulo 1"), ("CLASES", None, None)}


def test_the_panel_lists_work_in_progress_and_what_went_wrong(live_db, seed):
    """A finished job is not listed (the video itself says so); failed and
    cancelled ones stay so whoever was waiting can read why."""
    owner = seed.user()
    project = seed.project(owner)
    jobs.report_jobs(DesktopJobBatch(jobs=[
        report(project, "job-1", DesktopJobPhase.uploading),
        report(project, "job-2", DesktopJobPhase.done),
        report(project, "job-3", DesktopJobPhase.failed, error="No hay espacio en disco."),
        report(project, "job-4", DesktopJobPhase.cancelled),
    ]), live_db, owner)

    listed = jobs.list_my_jobs(live_db, owner)
    assert sorted(row.phase.value for row in listed) == ["cancelled", "failed", "uploading"]
    assert [row.error for row in listed if row.phase == DesktopJobPhase.failed] == [
        "No hay espacio en disco."]


def test_a_deleted_project_drops_out_of_the_panel(live_db, seed):
    owner = seed.user()
    project = seed.project(owner)
    jobs.report_jobs(DesktopJobBatch(jobs=[report(project, "job-1")]), live_db, owner)
    seed.trash(project)
    assert jobs.list_my_jobs(live_db, owner) == []


def test_a_job_that_stopped_reporting_is_interrupted(live_db, seed):
    """A closed app, a sleeping machine or a dropped network all look the same
    from here: the reports stop. Without this the panel would keep showing a
    progress bar frozen at 40% as if it were still advancing."""
    owner = seed.user()
    project = seed.project(owner)
    jobs.report_jobs(DesktopJobBatch(jobs=[
        report(project, "job-1", DesktopJobPhase.converting, percent=40),
        report(project, "job-2", DesktopJobPhase.failed),
    ]), live_db, owner)

    fresh = jobs.list_my_jobs(live_db, owner)
    assert all(not row.is_stalled for row in fresh), "un informe recién recibido está vivo"

    stale = datetime.now(timezone.utc) - jobs.STALLED_AFTER - timedelta(seconds=1)
    for row in live_db.query(DesktopJob).all():
        row.updated_at = stale
    live_db.flush()

    after = {row.phase: row.is_stalled for row in jobs.list_my_jobs(live_db, owner)}
    assert after[DesktopJobPhase.converting] is True
    assert after[DesktopJobPhase.failed] is False, "un trabajo terminado no se interrumpe"


def test_each_report_keeps_the_job_alive(live_db, seed):
    """`updated_at` is what tells a job still running from one that stopped, so
    it is touched on every report even when nothing else changed — SQLAlchemy's
    onupdate does not fire when no column actually changes."""
    owner = seed.user()
    project = seed.project(owner)
    jobs.report_jobs(DesktopJobBatch(jobs=[report(project, "job-1", percent=40)]), live_db, owner)

    row = live_db.query(DesktopJob).one()
    row.updated_at = datetime.now(timezone.utc) - jobs.STALLED_AFTER - timedelta(seconds=1)
    live_db.flush()
    assert jobs.list_my_jobs(live_db, owner)[0].is_stalled is True

    identical = jobs.report_jobs(DesktopJobBatch(jobs=[report(project, "job-1", percent=40)]),
                                 live_db, owner)
    assert identical[0].is_stalled is False, "repetir el mismo informe vuelve a dar señales de vida"


def test_old_finished_rows_are_swept_on_read(live_db, seed):
    """This table exists only to be read, so it is cleaned where we know it
    matters instead of by a worker. The desktop queue is the history."""
    owner = seed.user()
    project = seed.project(owner)
    jobs.report_jobs(DesktopJobBatch(jobs=[
        report(project, "job-1", DesktopJobPhase.failed),
        report(project, "job-2", DesktopJobPhase.converting),
    ]), live_db, owner)

    old = datetime.now(timezone.utc) - jobs.KEEP_FINISHED - timedelta(hours=1)
    for row in live_db.query(DesktopJob).all():
        row.updated_at = old
    live_db.flush()

    remaining = jobs.list_my_jobs(live_db, owner)
    assert [row.phase for row in remaining] == [DesktopJobPhase.converting]
    assert live_db.query(DesktopJob).count() == 1, "la fila vieja se borró, no solo se ocultó"


def test_the_report_is_validated_before_it_reaches_the_database():
    """Bad input is rejected by the schema, so the endpoint never has to guess."""
    project_id = uuid.uuid4()
    base = {"client_job_id": "job-1", "project_id": project_id,
            "label": "Clase 1.mp4", "phase": "converting"}
    for bad in ({"percent": 140}, {"percent": -1}, {"label": "   "},
                {"phase": "paused"}, {"eta_sec": -5}, {"client_job_id": ""}):
        with pytest.raises(Exception):
            DesktopJobReport(**{**base, **bad})

    assert DesktopJobReport(**base).percent is None
    # A whole queue, not a diff: bounded so one machine cannot flood the table.
    with pytest.raises(Exception):
        DesktopJobBatch(jobs=[DesktopJobReport(**base) for _ in range(201)])
