import React from 'react';
import { StackPage } from './navigation/StackPage';

/** First page of the root stack: the splash, which resets to sign-in or the tabs. */
export default function SplashPage() {
  return <StackPage name="splash" />;
}
