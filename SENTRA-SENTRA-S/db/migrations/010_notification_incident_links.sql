-- 010_notification_incident_links.sql
-- Incident notifications used to link to the JSON API (/api/incidents/42), so
-- clicking one showed raw data. New ones link to /incidents/42, which opens the
-- incident on the reader's dashboard; this rewrites the links already stored.
-- Only plain /api/incidents/<number> links are changed.
UPDATE notifications
   SET link = substr(link, 5)
 WHERE link GLOB '/api/incidents/[0-9]*'
   AND substr(link, 16) NOT GLOB '*[^0-9]*';
