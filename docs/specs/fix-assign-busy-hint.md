# Assign window says which trucks and drivers are taken

Branch `fix/assign-busy-hint`, cut from `feat/trip-desk-logins`. Short form: screen only.

## Problem
In "Assign a vehicle" and "Swap vehicle" an admin could pick a truck or driver that another trip already holds. The server then refused it on save (409).

## Change
- A truck or driver held by another trip shows that trip's code and cannot be picked.
- Same rule as the server: assigned or on the road, also while on hold. The server's check is unchanged and still decides.
- The Trip Desk window already did this and is unchanged.

## Checks
- [ ] Unit test for the rule
- [ ] Browser at 1440 and 390 px: a taken truck is greyed out with the trip code, a free one can be assigned

## Checkpoints
