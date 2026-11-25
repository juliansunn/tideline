"""python -m tideline: same as python -m tideline.build (the web app is now Next.js)."""

from .build import main

if __name__ == "__main__":
    raise SystemExit(main())
