#!/usr/bin/env bash
# Prepare the NEW photo drive. This ERASES the drive given as the argument.
#
#   sudo ops/photos/prepare-disk.sh            -> only lists drives, changes nothing
#   sudo ops/photos/prepare-disk.sh /dev/sdX   -> checks, then asks for the word ERASE
#
# Safety:
#   - Refuses the system disk (the one holding /).
#   - Refuses any drive that already has a filesystem or partitions (that is how the
#     TOSHIBA family-backup drive is protected: it has data, so it is never touched).
#   - Refuses any drive that is mounted.
#   - Nothing happens without typing ERASE.
set -euo pipefail

MNT=/srv/photos
LABEL=KLEIN-PHOTOS

echo "== Drives connected =="
lsblk -d -o NAME,SIZE,MODEL,TRAN,TYPE | grep -v loop
echo
[ $# -eq 1 ] || { echo "Nothing changed. Run again with the new drive, for example: $0 /dev/sdb"; exit 0; }

DEV=$1
[ -b "$DEV" ] || { echo "STOP: $DEV is not a drive"; exit 1; }
[ "$(lsblk -dno TYPE "$DEV")" = disk ] || { echo "STOP: give the whole drive (like /dev/sdb), not a partition"; exit 1; }

ROOTDEV=/dev/$(lsblk -no PKNAME "$(findmnt -no SOURCE /)")
[ "$DEV" != "$ROOTDEV" ] || { echo "STOP: $DEV is the system disk"; exit 1; }

if lsblk -no MOUNTPOINT "$DEV" | grep -q .; then echo "STOP: $DEV is mounted"; exit 1; fi
if [ "$(lsblk -no NAME "$DEV" | wc -l)" -gt 1 ]; then
  echo "STOP: $DEV already has partitions:"; lsblk -o NAME,SIZE,FSTYPE,LABEL "$DEV"
  echo "It may hold data (the TOSHIBA backup?). Not touching it."; exit 1
fi
if [ -n "$(blkid -o value -s TYPE "$DEV" 2>/dev/null || true)" ]; then
  echo "STOP: $DEV already holds a filesystem. Not touching it."; exit 1
fi

echo "About to ERASE: $(lsblk -dno SIZE,MODEL "$DEV") ($DEV)"
read -r -p "Type ERASE to continue: " ok
[ "$ok" = ERASE ] || { echo "Cancelled. Nothing changed."; exit 1; }

parted -s "$DEV" mklabel gpt mkpart photos ext4 0% 100%
udevadm settle
PART=$(lsblk -lnpo NAME "$DEV" | sed -n 2p)
mkfs.ext4 -q -L "$LABEL" -m 1 "$PART"
UUID=$(blkid -o value -s UUID "$PART")

# The empty mount folder is made immutable: if the drive is ever missing,
# nothing can fill the system disk by writing photos into the bare folder.
mkdir -p "$MNT"
chattr +i "$MNT"
grep -q "$UUID" /etc/fstab || echo "UUID=$UUID $MNT ext4 defaults,noatime,nofail,x-systemd.device-timeout=30s 0 2" >> /etc/fstab
systemctl daemon-reload
mount "$MNT"
mkdir -p "$MNT/library"
chown -R 1000:1000 "$MNT/library"
echo "Done: $(df -h --output=size,avail "$MNT" | tail -1) on $MNT"
