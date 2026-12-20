-- Deleting a survey used to leave its shares behind (no foreign key); a survey created later under the same id inherited them.
DELETE FROM survey_shares WHERE survey_id NOT IN (SELECT id FROM surveys);
