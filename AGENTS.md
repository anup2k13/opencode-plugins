# Repository-wide research policy

This applies to every session and delegated task in this repository, including all plugin subdirectories.

- Store all research in the single `.research/` directory at the repository root. Resolve the root with `git rev-parse --show-toplevel`, regardless of the current working directory. Use `.research/<plugin-or-topic>/` to organize notes, comparisons, inventories, downloaded reference material, and research artifacts. Create the directory if missing.
- Keep research local. Never stage, commit, push, publish, upload, or include it in packages, releases, GitHub issues, pull requests, CI artifacts, or shared archives. Do not copy research notes into tracked files or link to private research paths in public documentation. Preserve required licenses and attribution.
- Give delegated agents the same storage and privacy instructions. If research is already stored elsewhere in the repository, move it into the common folder without overwriting existing work.
- Before committing or publishing, check staged paths and package or archive contents. Stop if research is included. Never bypass ignore rules or hooks to include research.
