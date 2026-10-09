"use client";

import { Suspense } from "react";
import { LoginScreen } from "@/components/auth/login-screen";

/** Finance portal sign-in: same accounts and security as the main login; lands on the finance dashboard. */
export default function FinanceLoginPage() {
  return (
    <Suspense>
      <LoginScreen portal="finance" />
    </Suspense>
  );
}
