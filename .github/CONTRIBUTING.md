# Before you push

**Copy older than 25 December 2026?** Get a fresh one. The commit messages were tidied that day, so every commit has a new number. The files, authors and dates are the same.

```bash
git branch my-work            # keep anything you haven't pushed
git fetch origin
git checkout main && git reset --hard origin/main
git cherry-pick <your-commit> # bring your own work across, one commit at a time
```

Commit or stash unfinished files first: `--hard` throws them away.

Forgot, and `git pull` says "unrelated histories"? Clone it again, or open an issue and we'll move your work over for you.

**Sign with your own name only.** No assistant signatures or co-author lines. If a coding agent did part of the work and it matters, say "a coding agent" in the message.
