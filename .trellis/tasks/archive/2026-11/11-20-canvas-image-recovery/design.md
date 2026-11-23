# Design

Store compact request state on the Canvas node attempt and on each per-image child. Persist before sending a generation POST. An interrupted send without a durable provider task ID becomes uncertain. Use existing queue leases and delayed rescheduling. Keep asynchronous receipt handling independent of submission tracking.

Project the state into Canvas run and schedule details. Add an authenticated V2 repair action that persists retry intent before contacting the worker. Eligibility is derived from the frozen run and latest attempt with no external-write descendants. Bind confirmation and duplicate detection to the current target attempts, and preserve previously completed images and result records.
