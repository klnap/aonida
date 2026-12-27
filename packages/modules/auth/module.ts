import { Module } from 'aonida/models/types'
import Administrator from './models/administrator.js'
import ApiToken from './models/api-token.js'
import Grant from './models/grant.js'
import Identity from './models/identity.js'
import Invitation from './models/invitation.js'
import LayoutPreference from './models/layout-preference.js'
import OAuthAccessToken from './models/oauth-access-token.js'
import OAuthClient from './models/oauth-client.js'
import OAuthClientAssertion from './models/oauth-client-assertion.js'
import OAuthClientResource from './models/oauth-client-resource.js'
import OAuthConsent from './models/oauth-consent.js'
import OAuthRefreshToken from './models/oauth-refresh-token.js'
import OAuthResource from './models/oauth-resource.js'
import Profile from './models/profile.js'
import RateLimit from './models/rate-limit.js'
import Role from './models/role.js'
import Session from './models/session.js'
import SigningKey from './models/signing-key.js'
import Team from './models/team.js'
import TeamMember from './models/team-member.js'
import TeamRole from './models/team-role.js'
import User from './models/user.js'
import UserRole from './models/user-role.js'
import Verification from './models/verification.js'
import { inviteUser, permissions, authenticate, current, getSession, getUser, login, logout, status,
  loginWithCode, sendLoginCode, requestPasswordReset, resetPassword } from './services/session.js'

export default Module({
  name: 'auth',
  description: 'Verified session and credential identity',
  models: [
    Administrator, ApiToken, Grant, Identity,
    Invitation, LayoutPreference, OAuthAccessToken, OAuthClient,
    OAuthClientAssertion, OAuthClientResource, OAuthConsent, OAuthRefreshToken,
    OAuthResource, Profile, RateLimit, Session,
    SigningKey, User, Verification, Role, Team, TeamMember, TeamRole, UserRole,
  ],
  services: {
    current, permissions, getUser, getSession, login, logout, inviteUser, authenticate, status,
    loginWithCode, sendLoginCode, requestPasswordReset, resetPassword,
  },
})
