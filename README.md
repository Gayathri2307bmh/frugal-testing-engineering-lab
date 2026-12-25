<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/aa3db455-686d-4714-a03c-cbe3ea682f07

## Run Locally

**Prerequisites:**  Node.js

1. Install dependencies:
   `npm install`
2. Run the interactive workbench:
   `npm run dev`
3. Open `http://localhost:3000`, or use `PORT=3100 npm run dev` when port 3000 is occupied or intercepted.

Optional Q2 signing secret:
```powershell
$env:Q2_HMAC_SECRET = "replace-with-a-random-secret"
```

## Executable Test Suites

Run Q1 with a live WebSocket server:

```powershell
cd FrugalTesting_Assignment\Q1_Canvas_Automation
python app\websocket_server.py
# In a second terminal:
python -m pytest -v
```

Run Q2:

```powershell
cd FrugalTesting_Assignment\Q2_API_Replay_Testing
python -m pytest -v tests/test_replay.py
python -m pytest -v tests/test_express_replay.py
python -m pytest -v
```

The Express module starts and stops the Node workbench on port `3107`.

Run Q3:

```powershell
cd FrugalTesting_Assignment\Q3_Shadow_DOM
python -m pytest -v
```
