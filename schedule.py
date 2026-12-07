"""Enable, disable or show only the two schedules owned by this project.

macOS runs them with launchd (scripts/install_*.sh), Linux with systemd user timers and
Windows with Task Scheduler; those two start scripts/run_job.py.
"""
from __future__ import annotations
import argparse
from collections import deque
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from typing import NamedTuple
from xml.sax.saxutils import escape

ROOT = Path(__file__).resolve().parent.parent


class Schedule(NamedTuple):
    label: str
    installer: str
    status: str
    minutes: int
    log: str


SCHEDULES = {
    'profile': Schedule('com.naukri-bot.profile-update', 'install_profile_updater.sh', 'profile_update_status.sh',
                        15, 'profile_update.log'),
    'linkedin': Schedule('com.naukri-bot.linkedin-post', 'install_linkedin_poster.sh', 'linkedin_status.sh',
                         30, 'linkedin.log'),
}


def change_schedule(schedule, mode, run=subprocess.run, uid=None):
    if schedule not in SCHEDULES or mode not in ('enable', 'disable'):
        raise ValueError('Choose profile or linkedin, and enable or disable.')
    if sys.platform == 'linux':
        _change_systemd(schedule, mode, run)
        return
    if sys.platform == 'win32':
        _change_task(schedule, mode, run)
        return
    if sys.platform != 'darwin':
        raise ValueError('These schedules need macOS launchd, Linux systemd or Windows Task Scheduler.')
    label, installer = SCHEDULES[schedule][:2]
    target = f'gui/{os.getuid() if uid is None else uid}/{label}'
    if mode == 'disable':
        # Persist disabled state, retaining the plist so no unrelated file is deleted.
        run(['/bin/launchctl', 'disable', target], check=True)
        result = run(['/bin/launchctl', 'bootout', target], capture_output=True, text=True)
        if result.returncode:
            # A schedule which wasn't loaded is already stopped. Other failures must surface.
            probe = run(['/bin/launchctl', 'print', target], capture_output=True, text=True)
            if probe.returncode == 0:
                raise RuntimeError('Future launches are disabled, but the loaded job could not be stopped. Check schedule status.')
        print(f'{schedule.title()} schedule disabled. Manual dashboard runs are still available.')
    else:
        run(['/bin/launchctl', 'enable', target], check=True)
        run(['/bin/zsh', str(ROOT / 'scripts' / installer)], check=True)


def show_status(schedule, run=subprocess.run):
    if sys.platform == 'darwin':
        run(['/bin/zsh', str(ROOT / 'scripts' / SCHEDULES[schedule].status)], check=True)
        return
    print('== Schedule')
    if sys.platform == 'linux':
        unit = f'morrow-{schedule}'
        if (_units() / f'{unit}.timer').exists():
            commands = (['systemctl', '--user', 'list-timers', '--all', '--no-pager', f'{unit}.timer'],
                        ['systemctl', '--user', 'show', f'{unit}.service', '--property=Result,ExecMainStatus'])
            lines = [line for argv in commands for line in run(argv, capture_output=True, text=True).stdout.splitlines()]
        else:
            lines = ['NOT INSTALLED - turn the schedule on first']
    elif sys.platform == 'win32':
        result = run(['schtasks', '/Query', '/TN', _task(schedule), '/FO', 'LIST', '/V'], capture_output=True, text=True)
        lines = result.stdout.splitlines() if result.returncode == 0 else ['NOT INSTALLED - turn the schedule on first']
        # Field names are localised; show every field when these English ones are not there.
        lines = [line for line in lines if line.split(':', 1)[0].strip() in _TASK_FIELDS] or lines
    else:
        raise ValueError('These schedules need macOS launchd, Linux systemd or Windows Task Scheduler.')
    for line in lines:
        print('  ' + line.strip())
    log = Path('user', 'logs', SCHEDULES[schedule].log)
    print(f'== Last 8 log lines ({log.as_posix()})')
    try:
        with (ROOT / log).open(encoding='utf-8', errors='replace') as stream:
            for line in deque(stream, maxlen=8):
                print('  ' + line.rstrip()[:150])
    except FileNotFoundError:
        pass


# --- Linux: systemd user timers --------------------------------------------------------------


def _units():
    return Path(os.environ.get('XDG_CONFIG_HOME') or Path.home() / '.config') / 'systemd' / 'user'


def _word(value):
    """One quoted word of a systemd command line; % and $ would otherwise be expanded."""
    value = str(value).replace('\\', '\\\\').replace('"', '\\"')
    return '"%s"' % value.replace('%', '%%').replace('$', '$$')


def _change_systemd(schedule, mode, run):
    unit = f'morrow-{schedule}'
    units = _units()
    if mode == 'disable':
        # Keep the unit files, as macOS keeps its plist; a run in progress stops like launchctl bootout.
        if (units / f'{unit}.timer').exists():
            run(['systemctl', '--user', 'disable', '--now', f'{unit}.timer'], check=True)
            run(['systemctl', '--user', 'stop', f'{unit}.service'], check=True)
        print(f'{schedule.title()} schedule disabled. Manual dashboard runs are still available.')
        return
    units.mkdir(parents=True, exist_ok=True)
    command = ' '.join(map(_word, (sys.executable, ROOT / 'scripts' / 'run_job.py', schedule)))
    (units / f'{unit}.service').write_text(
        f'[Unit]\nDescription=Morrow {schedule} schedule\n\n[Service]\nType=oneshot\nExecStart={command}\n',
        encoding='utf-8')
    # Persistent: a run missed while the computer was off or asleep happens when it is back.
    (units / f'{unit}.timer').write_text(
        f'[Unit]\nDescription=Morrow {schedule} schedule\n\n[Timer]\n'
        f'OnCalendar=*:0/{SCHEDULES[schedule].minutes}\nPersistent=true\n\n[Install]\nWantedBy=timers.target\n',
        encoding='utf-8')
    run(['systemctl', '--user', 'daemon-reload'], check=True)
    run(['systemctl', '--user', 'enable', '--now', f'{unit}.timer'], check=True)
    print(f'{schedule.title()} schedule enabled: every {SCHEDULES[schedule].minutes} minutes while you are signed in.')


# --- Windows: Task Scheduler -----------------------------------------------------------------

_TASK_FIELDS = {'Status', 'Scheduled Task State', 'Next Run Time', 'Last Run Time', 'Last Result'}


def _task(schedule):
    return f'Morrow\\{schedule}'


def task_xml(schedule):
    """The task definition: every few minutes while this user is signed in, catching up missed runs."""
    python = Path(sys.executable)
    # pythonw runs without a console window popping up every few minutes.
    windowless = python.with_name('pythonw.exe')
    command = windowless if windowless.exists() else python
    domain, user = os.environ.get('USERDOMAIN'), os.environ.get('USERNAME', '')
    account = escape(domain + '\\' + user if domain else user)
    arguments = escape('"%s" %s' % (ROOT / 'scripts' / 'run_job.py', schedule))
    return f'''<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Morrow {schedule} schedule</Description></RegistrationInfo>
  <Triggers>
    <TimeTrigger>
      <Repetition><Interval>PT{SCHEDULES[schedule].minutes}M</Interval></Repetition>
      <StartBoundary>2026-01-01T00:00:00</StartBoundary>
      <Enabled>true</Enabled>
    </TimeTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>{account}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>{escape(str(command))}</Command>
      <Arguments>{arguments}</Arguments>
      <WorkingDirectory>{escape(str(ROOT))}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
'''


def _change_task(schedule, mode, run):
    task = _task(schedule)
    if mode == 'disable':
        # Keep the task, as macOS keeps its plist; a run in progress stops like launchctl bootout.
        if run(['schtasks', '/Query', '/TN', task], capture_output=True).returncode == 0:
            run(['schtasks', '/Change', '/TN', task, '/DISABLE'], check=True)
            run(['schtasks', '/End', '/TN', task], capture_output=True)  # Nothing running is no error.
        print(f'{schedule.title()} schedule disabled. Manual dashboard runs are still available.')
        return
    descriptor, definition = tempfile.mkstemp(suffix='.xml')
    try:
        # schtasks reads the UTF-16 its own exports use.
        with os.fdopen(descriptor, 'w', encoding='utf-16') as stream:
            stream.write(task_xml(schedule))
        run(['schtasks', '/Create', '/F', '/TN', task, '/XML', definition], check=True)
    finally:
        os.unlink(definition)
    print(f'{schedule.title()} schedule enabled: every {SCHEDULES[schedule].minutes} minutes while you are signed in.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('schedule', choices=SCHEDULES)
    parser.add_argument('mode', choices=('enable', 'disable', 'status'))
    args = parser.parse_args()
    try:
        if args.mode == 'status':
            show_status(args.schedule)
        else:
            change_schedule(args.schedule, args.mode)
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as exc:
        print(str(exc), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
