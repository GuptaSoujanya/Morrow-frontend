"""schedule.py owns only its two schedules: launchd on macOS, systemd timers on Linux, Task Scheduler on Windows."""
import importlib.util
from pathlib import Path
from types import SimpleNamespace
import xml.etree.ElementTree as ElementTree

import pytest

_spec = importlib.util.spec_from_file_location('dashboard_schedule', Path(__file__).resolve().parents[1] / 'schedule.py')
schedule = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(schedule)
TASK = '{http://schemas.microsoft.com/windows/2004/02/mit/task}'


@pytest.fixture
def system(tmp_path, monkeypatch):
    """A checkout whose path needs quoting everywhere, and a recording subprocess.run."""
    root = tmp_path / 'My %Morrow & $HOME'
    (root / 'user' / 'logs').mkdir(parents=True)
    monkeypatch.setattr(schedule, 'ROOT', root)
    monkeypatch.setenv('XDG_CONFIG_HOME', str(tmp_path / 'config'))
    calls = []

    def run(argv, **kwargs):
        calls.append(argv)
        if argv[:2] == ['schtasks', '/Create']:
            definition = Path(argv[argv.index('/XML') + 1])
            calls.append(definition.read_text(encoding='utf-16'))
        return SimpleNamespace(returncode=0, stdout='')
    return SimpleNamespace(root=root, units=tmp_path / 'config' / 'systemd' / 'user', calls=calls, run=run)


def test_linux_enable_writes_a_quoted_timer_unit_and_starts_it(system, monkeypatch):
    monkeypatch.setattr(schedule.sys, 'platform', 'linux')
    monkeypatch.setattr(schedule.sys, 'executable', '/opt/py 3/bin/python')
    schedule.change_schedule('profile', 'enable', run=system.run)
    service = (system.units / 'morrow-profile.service').read_text(encoding='utf-8')
    run_job = str(system.root / 'scripts' / 'run_job.py').replace('%', '%%').replace('$', '$$')
    assert f'ExecStart="/opt/py 3/bin/python" "{run_job}" "profile"\n' in service
    timer = (system.units / 'morrow-profile.timer').read_text(encoding='utf-8')
    assert 'OnCalendar=*:0/15\nPersistent=true\n' in timer and 'WantedBy=timers.target' in timer
    assert system.calls == [['systemctl', '--user', 'daemon-reload'],
                            ['systemctl', '--user', 'enable', '--now', 'morrow-profile.timer']]


def test_linux_disable_keeps_the_units_and_touches_nothing_it_did_not_install(system, monkeypatch):
    monkeypatch.setattr(schedule.sys, 'platform', 'linux')
    schedule.change_schedule('linkedin', 'disable', run=system.run)
    assert system.calls == []
    schedule.change_schedule('linkedin', 'enable', run=system.run)
    system.calls.clear()
    schedule.change_schedule('linkedin', 'disable', run=system.run)
    assert system.calls == [['systemctl', '--user', 'disable', '--now', 'morrow-linkedin.timer'],
                            ['systemctl', '--user', 'stop', 'morrow-linkedin.service']]
    assert (system.units / 'morrow-linkedin.timer').exists()


def test_windows_enable_registers_a_windowless_repeating_task(system, monkeypatch, tmp_path):
    monkeypatch.setattr(schedule.sys, 'platform', 'win32')
    for name in ('python.exe', 'pythonw.exe'):
        (tmp_path / name).touch()
    monkeypatch.setattr(schedule.sys, 'executable', str(tmp_path / 'python.exe'))
    monkeypatch.setenv('USERDOMAIN', 'DESKTOP-1')
    monkeypatch.setenv('USERNAME', 'jane')
    schedule.change_schedule('linkedin', 'enable', run=system.run)
    create, definition = system.calls
    assert create[:5] == ['schtasks', '/Create', '/F', '/TN', 'Morrow\\linkedin']
    assert not Path(create[-1]).exists()
    task = ElementTree.fromstring(definition.encode('utf-16'))
    assert task.findtext(f'.//{TASK}Interval') == 'PT30M'
    assert task.findtext(f'.//{TASK}UserId') == 'DESKTOP-1\\jane'
    assert task.findtext(f'.//{TASK}Command') == str(tmp_path / 'pythonw.exe')
    assert task.findtext(f'.//{TASK}Arguments') == '"%s" linkedin' % (system.root / 'scripts' / 'run_job.py')
    assert task.findtext(f'.//{TASK}WorkingDirectory') == str(system.root)


def test_windows_disable_keeps_the_task_and_stops_a_run_in_progress(system, monkeypatch):
    monkeypatch.setattr(schedule.sys, 'platform', 'win32')
    schedule.change_schedule('profile', 'disable', run=system.run)
    assert system.calls == [['schtasks', '/Query', '/TN', 'Morrow\\profile'],
                            ['schtasks', '/Change', '/TN', 'Morrow\\profile', '/DISABLE'],
                            ['schtasks', '/End', '/TN', 'Morrow\\profile']]


def test_status_runs_the_macos_check_or_reports_the_schedule_and_log(system, monkeypatch, capsys):
    monkeypatch.setattr(schedule.sys, 'platform', 'darwin')
    schedule.show_status('profile', run=system.run)
    assert system.calls == [['/bin/zsh', str(system.root / 'scripts' / 'profile_update_status.sh')]]
    monkeypatch.setattr(schedule.sys, 'platform', 'linux')
    (system.root / 'user' / 'logs' / 'profile_update.log').write_text(''.join(f'line {n}\n' for n in range(20)))
    schedule.show_status('profile', run=system.run)
    out = capsys.readouterr().out
    assert 'NOT INSTALLED' in out and '  line 19' in out and '  line 11\n' not in out
