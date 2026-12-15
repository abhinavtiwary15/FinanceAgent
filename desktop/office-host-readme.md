# FinAgent Office Host preview

Extract the archive on the firm-owned Windows x64 host. The host bundle
includes Node.js and Python. Keep its data directory and TLS private key in
separate locations with access limited to the host operator. Use a firm
certificate naming the host's private IPv4 address in its IP SAN.

From the extracted directory, configure the host, create your first named
reviewer and start the workspace. Replace the sample paths, address and
client identifier with the office configuration.

```powershell
.\office.cmd configure office-1 C:\FinAgentData https://192.168.1.25:3443 C:\FinAgentTLS\office.pem C:\FinAgentTLS\office-key.pem
.\office.cmd users enroll reviewer ca 29AAAAA0000A1Z5 --admin
.\office.cmd start
```

In a second terminal on the host, issue a pairing code with
`.\office.cmd users pair-code "Reviewer workstation"`. Share the address
and the SHA-256 certificate fingerprint from the host console through a
trusted channel. Staff enter the one-time code in the launcher and use
their individual key for sign-in. Treat access keys like passwords.

Private office reconciliation, data quality and exports use imported local
records. Use `/api/local-ready` with a named office account to check local
storage and the import worker.

### Renew the host certificate

Run `office.cmd certificate` to see the configured files' fingerprint and
expiry in UTC. Before replacing them, run
`office.cmd certificate C:\FinAgentTLS\replacement.pem C:\FinAgentTLS\replacement-key.pem`.
This checks the validity period, office IP and matching private key without
changing the host. Stop the host, keep a protected copy of the previous files,
replace both configured files and start it again. Share the new fingerprint
through the same trusted channel used for setup. Issue fresh pairing codes
for desktop staff and have them join with the new fingerprint and their
existing individual access keys.

Stop the host before running `.\office.cmd backup D:\OfficeBackups\period-01.finagent-backup`.
The command refuses to snapshot while a host run started by this package
holds the data-directory lock. The backup file must be new. Enter and confirm
a strong recovery passphrase at the prompt and keep it separately in the
firm's approved credential store. Keep the original and recovery workspaces
on protected volumes. FinAgent briefly stages plaintext there during
backup or recovery and clears that temporary data after the command.

To rehearse recovery, run
`.\office.cmd restore D:\OfficeBackups\period-01.finagent-backup C:\FinAgentRecovered`
into a new directory. Restore verifies the backup before writing the destination
and can run before a host is configured. Configure a separate host profile for
the recovered directory. Rotate the surviving staff keys and issue new pairing
codes. The backup covers local application state. Maintain the host TLS
private key and configuration through the firm's separate recovery process.

The settings file is `%LOCALAPPDATA%\FinAgentOffice\host.json`. Set
`FINAGENT_OFFICE_CONFIG` to a different absolute path for a separate profile.

If the import reports unsupported source rows, the close board labels the
period as partial. A reviewer can sign a qualified working pack after
recording how the excluded rows will be reviewed. The JSON and PDF keep
that qualification with the signed pack.

The Purchase Register intake accepts a single-month TallyPrime XML export
in the supported accounting voucher format. Review the company GSTIN,
booking month, accepted amounts and excluded vouchers in the staging
screen. Use a mapped CSV or Excel register if the export uses item
allocations or lacks explicit taxable values.
### Start automatically with Windows

First test the configured host with `.\office.cmd start` and stop it with
`Ctrl+C`. From an administrator PowerShell, register the startup task with
the local Windows account that should run the office. Replace the account
and profile values below. Choose an account with access to the host bundle,
its encrypted data volume, and the certificate and key files.

```powershell
.\office-task.ps1 -Action Register -Operator 'OFFICE-PC\finagent-host' -ConfigPath 'C:\FinAgentData\host.json'
.\office-task.ps1 -Action Start -ConfigPath 'C:\FinAgentData\host.json'
.\office-task.ps1 -Action Status -ConfigPath 'C:\FinAgentData\host.json'
```

The task runs with limited privileges and does not store a password. Use
local disks for the bundle, data and keys. The selected account must have
the Windows "Log on as a batch job" right and must be able to read the files
without an interactive login. Check task status and device access after a reboot.
The host checks the TLS certificate, local storage and bundled import worker
before accepting connections. `office.cmd status` shows the most recent
startup result, including the failed step if Windows started it unattended.
The startup task can start on battery and continues when AC power drops.
Use `-Action Status` to see the registered task's power settings. To apply the
updated settings to an older task, stop it, remove it, and register it again
with the same operator and configuration path.

Before an offline backup, use `.\office.cmd stop` or
`.\office-task.ps1 -Action Stop -ConfigPath 'C:\FinAgentData\host.json'`.
This allows the host to close its database connections. Start it again
after the backup finishes. Use `-Action Remove` on a stopped task to remove
automatic startup. The foreground command remains available for diagnostics.

### Optional local speech-to-text (browser-only)

Local speech-to-text (`faster-whisper` on CPU) is **browser-only** in this
release and is **not included** in the packaged Windows office host archive or
the Electron desktop launcher (`desktop/main.cjs` denies microphone
permissions, and the Push-to-Talk control stays hidden there). When running a
separate browser-connected server with speech configured, operators must install
`faster-whisper` and download model files into `<data>\models\whisper` (or
`FINAGENT_WHISPER_MODEL_DIR`) ahead of time; set `FINAGENT_SPEECH_ENABLED=false`
to disable it. FinAgent passes recorded audio in memory over worker stdin
without creating an audio file. Synthetic tests cover the application path.
OS-level swap, Python dependency internals, real faster-whisper inference,
native decoder egress, speech accuracy, and packaging remain **UNVERIFIED**.
See `docs/local-speech-setup.md` for details.
