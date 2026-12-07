# anyCMS: Flask starter

Run it locally (Python 3.12, as in CI and the Docker image), from this folder:

```bash
pip install -r requirements.txt
CONTENT_DIR=./.content python app.py   # http://localhost:8080
```

Webhook path `/webhooks/visibly`. Deploying, variables and the error table: [root README, Start building](../../README.md#start-building). Tests: `python test_e2e.py && python test_store.py`.
