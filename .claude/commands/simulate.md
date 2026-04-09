Run a local webhook simulation and report results.

## Steps

1. Check if Redis is running: `docker ps | grep redis`
   - If not running, warn the user and suggest `docker-compose up redis -d`
2. Run the simulation:
   - If `$ARGUMENTS` is provided: `npm run simulate "$ARGUMENTS"`
   - If no arguments: `npm run simulate`
3. Report:
   - Whether the job was queued successfully
   - Any errors from the simulation output
   - The jobId if visible in output

## Notes
- This does NOT start the server or worker — those must already be running
- If the simulation fails with connection errors, suggest starting the server/worker first
