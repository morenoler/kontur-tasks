-- Only the isolated local Compose profile loads this file.
SELECT 'CREATE DATABASE kontur_test' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname='kontur_test') \gexec
