import React from 'react';
import { StackPage } from './navigation/StackPage';

/** Pages outside the tabs (sign-in, onboarding), pushed on the root native stack. */
export default function RootPage() {
  return <StackPage />;
}
