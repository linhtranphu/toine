#!/system/bin/sh
# Keeps the Sonim's battery between LOW and HIGH while it stays plugged in: charging is cut at HIGH and allowed again at LOW.
# Needs root (the kernel switch is root-only); on this userdebug build root comes from adb. Install and start from a PC with the
# phone on USB (see README, "Giữ pin 40-80%"). A reboot resets the switch to "charging" and does NOT restart this script.
HIGH=${HIGH:-80}
LOW=${LOW:-40}
SW=/sys/class/power_supply/battery/input_suspend
CAP=/sys/class/power_supply/battery/capacity
DIR=/data/local/tmp
LOG=$DIR/charge-cycle.log
PIDFILE=$DIR/charge-cycle.pid

# one instance: stop the previous one (its trap re-enables charging; the loop below decides again within a second)
old=$(cat $PIDFILE 2>/dev/null)
if [ -n "$old" ] && [ "$old" != "$$" ] && grep -q charge-cycle /proc/$old/cmdline 2>/dev/null; then
  kill $old 2>/dev/null
  sleep 1
fi
echo $$ > $PIDFILE
# leave adbd's cgroup: init SIGKILLs that whole group whenever adbd restarts (USB replug), which left charging off for good
echo $$ > /acct/cgroup.procs

say() { echo "$(date '+%Y-%m-%d %H:%M:%S') $1" >> $LOG; }
# never leave the phone unable to charge when this script stops
trap 'echo 0 > $SW; say "stopped: charging enabled"; exit 0' INT TERM HUP

say "started: stop charging at $HIGH%, resume at $LOW%"
while :; do
  cap=$(cat $CAP)
  cur=$(cat $SW)
  if [ "$cap" -ge "$HIGH" ] && [ "$cur" = 0 ]; then
    echo 1 > $SW
    say "$cap%: charging stopped"
  elif [ "$cap" -le "$LOW" ] && [ "$cur" = 1 ]; then
    echo 0 > $SW
    say "$cap%: charging resumed"
  fi
  sleep 60 &
  wait $! # so a signal runs the trap at once instead of after the sleep
done
