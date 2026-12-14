#!/system/bin/sh
# Keeps the Sonim's battery healthy while it stays plugged in: the battery stops taking charge at HIGH% or at HOT degrees,
# and takes charge again at LOW% and COOL degrees. While it is stopped the phone runs straight from the USB supply
# (the battery neither charges nor drains), so it is not the old "cut the supply and run on battery".
# Needs root (the kernel switch is root-only); on this userdebug build root comes from adb. Install and start from a PC with the
# phone on USB (see README, "Giữ pin 40-80%"). A reboot resets the switch to "charging" and does NOT restart this script.
HIGH=${HIGH:-80}
LOW=${LOW:-40}
HOT=${HOT:-45}
COOL=${COOL:-40}
# the charger's own "do not charge" vote (Qualcomm PM660): the USB supply stays on, unlike battery/input_suspend
SW=/sys/kernel/debug/pmic-votable/CHG_DISABLE
BAT=/sys/class/power_supply/battery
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
trap 'echo 0 > $SW/force_active; say "stopped: charging enabled"; exit 0' INT TERM HUP

if [ ! -w $SW/force_active ]; then
  say "cannot start: $SW is missing"
  exit 1
fi
echo 0 > $BAT/input_suspend # the supply itself stays on; an older version of this script cut it
echo 1 > $SW/force_val

say "started: stop charging at $HIGH% or ${HOT}C, resume at $LOW% and ${COOL}C"
full=0
hot=0
while :; do
  cap=$(cat $BAT/capacity)
  temp=$(($(cat $BAT/temp) / 10))
  if [ "$cap" -ge "$HIGH" ]; then full=1; elif [ "$cap" -le "$LOW" ]; then full=0; fi
  if [ "$temp" -ge "$HOT" ]; then hot=1; elif [ "$temp" -le "$COOL" ]; then hot=0; fi
  want=$((full | hot))
  if [ "$want" != "$(cat $SW/force_active)" ]; then
    echo $want > $SW/force_active
    if [ $want = 1 ]; then say "$cap% ${temp}C: charging stopped, running from the supply"; else say "$cap% ${temp}C: charging resumed"; fi
  fi
  sleep 60 &
  wait $! # so a signal runs the trap at once instead of after the sleep
done
