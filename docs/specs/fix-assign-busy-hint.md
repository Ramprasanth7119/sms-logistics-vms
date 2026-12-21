# Assign window says which trucks and drivers are taken

Branch `fix/assign-busy-hint`, cut from `feat/trip-desk-logins`. Short form: screen only.

## Problem
In "Assign a vehicle" and "Swap vehicle" an admin could pick a truck or driver that another trip already holds. The server then refused it on save (409).

## Change
- A truck or driver held by another trip shows that trip's code and cannot be picked.
- Same rule as the server: assigned or on the road, also while on hold. The server's check is unchanged and still decides.
- The Trip Desk window already did this and is unchanged.

## Checks
- [x] Unit test for the rule
- [x] Browser at 1440 and 390 px: a taken truck is greyed out with the trip code, a free one can be assigned

## Checkpoints
Checkpoint: PASS 2eda0d3 2026-12-19 frontend 0 must-fix
- Known limit: the lookup reads up to 200 active and 200 assigned trips. Beyond that a taken truck looks free, and the server refuses it on save as before.
- Known limit: a free truck whose usual driver is on another trip is still offered; choose another driver, or the server refuses it.
