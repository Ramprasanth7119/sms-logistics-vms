import "server-only";

// Loads every backend module once: each module's index.ts imports its collections (policies,
// indexes), routes and jobs. Order does not matter; routes are matched by specificity.
import "../core/collections";
import "./auth";
import "./users";
import "./tenants";
import "./audit";
import "./health";
import "./files";
import "./search";
import "./master-data";
import "./fleet";
import "./overview";
import "./sync";
import "./trips";
import "./tracking";
import "./fuel";
import "./maintenance";
import "./finance";
import "./alerts";
import "./reports";
import "./board";
import "./dashboard";
import "./advances";
import "./imports";
import "./rates";
import "./exports";
import "./client-portal";
import "./desk";
import "./internal";
