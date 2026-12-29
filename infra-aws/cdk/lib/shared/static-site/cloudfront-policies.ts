import * as cdk from 'aws-cdk-lib';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import { Construct } from 'constructs';
import type { NovaSafeEnvironment } from '../environments';
import { physicalName } from '../naming';

/** Extra CSP / header rules for sites that load third-party scripts at runtime. */
export type StaticSiteSecurityProfile = 'default' | 'google-sign-in';

export interface SecurityHeadersPolicyOptions {
  readonly frameAncestors?: readonly string[];
  readonly frameSrc?: readonly string[];
  readonly crossOriginResourcePolicy?: 'same-origin' | 'same-site' | 'cross-origin';
}

function buildContentSecurityPolicy(
  profile: StaticSiteSecurityProfile,
  options: SecurityHeadersPolicyOptions = {},
): string {
  const scriptSrc =
    profile === 'google-sign-in'
      ? "script-src 'self' 'unsafe-inline' https://accounts.google.com"
      : "script-src 'self' 'unsafe-inline'";

  const connectSrc =
    profile === 'google-sign-in'
      ? "connect-src 'self' https://*.novasafe.io https://accounts.google.com https://oauth2.googleapis.com"
      : "connect-src 'self' https://*.novasafe.io";

  const frameAncestors = options.frameAncestors?.length
    ? `frame-ancestors ${options.frameAncestors.join(' ')}`
    : "frame-ancestors 'none'";

  const directives = [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "img-src 'self' data: https:",
    "font-src 'self' data: https://fonts.gstatic.com",
    connectSrc,
    frameAncestors,
    "base-uri 'self'",
    "form-action 'self'",
  ];

  if (profile === 'google-sign-in') {
    directives.push("frame-src 'self' https://accounts.google.com");
  } else if (options.frameSrc?.length) {
    directives.push(`frame-src 'self' ${options.frameSrc.join(' ')}`);
  }

  return directives.join('; ');
}

/**
 * CloudFront cache, origin request, and response header policies for React SPAs.
 *
 * Reused by Landing, App, and future static site stacks.
 */
export class StaticSiteCloudFrontPolicies extends Construct {
  /** Minimal caching for HTML shell and SPA routes. */
  public readonly htmlCachePolicy: cloudfront.CachePolicy;
  /** Aggressive caching for fingerprinted `/assets/*` bundles. */
  public readonly assetsCachePolicy: cloudfront.CachePolicy;
  /** S3 origin request policy (no cookies/query forwarding). */
  public readonly originRequestPolicy: cloudfront.OriginRequestPolicy;
  /** Security headers applied to all viewer responses. */
  public readonly responseHeadersPolicy: cloudfront.ResponseHeadersPolicy;

  public constructor(
    scope: Construct,
    id: string,
    props: {
      readonly environment: NovaSafeEnvironment;
      readonly siteName: string;
      readonly primaryDomain: string;
      readonly securityProfile?: StaticSiteSecurityProfile;
      readonly frameSrc?: readonly string[];
    },
  ) {
    super(scope, id);

    const prefix = physicalName(props.environment, props.siteName);
    const securityProfile = props.securityProfile ?? 'default';

    this.htmlCachePolicy = new cloudfront.CachePolicy(this, 'HtmlCachePolicy', {
      cachePolicyName: `${prefix}-html-cache`,
      comment: 'Minimal TTL for index.html; invalidate /index.html on deploy.',
      defaultTtl: cdk.Duration.seconds(0),
      minTtl: cdk.Duration.seconds(0),
      maxTtl: cdk.Duration.minutes(5),
      enableAcceptEncodingBrotli: true,
      enableAcceptEncodingGzip: true,
      headerBehavior: cloudfront.CacheHeaderBehavior.none(),
      queryStringBehavior: cloudfront.CacheQueryStringBehavior.none(),
      cookieBehavior: cloudfront.CacheCookieBehavior.none(),
    });

    this.assetsCachePolicy = new cloudfront.CachePolicy(this, 'AssetsCachePolicy', {
      cachePolicyName: `${prefix}-assets-cache`,
      comment: 'Long TTL for fingerprinted /assets/*; hashing busts cache.',
      defaultTtl: cdk.Duration.days(365),
      minTtl: cdk.Duration.days(1),
      maxTtl: cdk.Duration.days(365),
      enableAcceptEncodingBrotli: true,
      enableAcceptEncodingGzip: true,
      headerBehavior: cloudfront.CacheHeaderBehavior.none(),
      queryStringBehavior: cloudfront.CacheQueryStringBehavior.none(),
      cookieBehavior: cloudfront.CacheCookieBehavior.none(),
    });

    this.originRequestPolicy = new cloudfront.OriginRequestPolicy(this, 'OriginRequestPolicy', {
      originRequestPolicyName: `${prefix}-origin-request`,
      comment: 'Forward only the minimum required headers to the private S3 origin.',
      headerBehavior: cloudfront.OriginRequestHeaderBehavior.none(),
      queryStringBehavior: cloudfront.OriginRequestQueryStringBehavior.none(),
      cookieBehavior: cloudfront.OriginRequestCookieBehavior.none(),
    });

    this.responseHeadersPolicy = createSecurityHeadersPolicy(this, 'ResponseHeadersPolicy', {
      name: `${prefix}-security-headers`,
      comment: `Security headers for ${props.primaryDomain}`,
      securityProfile,
      ...(props.frameSrc !== undefined ? { frameSrc: props.frameSrc } : {}),
    });
  }
}

/** Security response headers for a given profile. */
export function createSecurityHeadersPolicy(
  scope: Construct,
  id: string,
  props: {
    readonly name: string;
    readonly comment: string;
    readonly securityProfile: StaticSiteSecurityProfile;
  } & SecurityHeadersPolicyOptions,
): cloudfront.ResponseHeadersPolicy {
  const { securityProfile } = props;
  const embeddable = Boolean(props.frameAncestors?.length);
  const contentSecurityPolicy = buildContentSecurityPolicy(securityProfile, {
    ...(props.frameAncestors !== undefined ? { frameAncestors: props.frameAncestors } : {}),
    ...(props.frameSrc !== undefined ? { frameSrc: props.frameSrc } : {}),
  });
  const crossOriginOpenerPolicy =
    securityProfile === 'google-sign-in' ? 'same-origin-allow-popups' : 'same-origin';
  const crossOriginResourcePolicy =
    props.crossOriginResourcePolicy ?? (embeddable ? 'same-site' : 'same-origin');

  return new cloudfront.ResponseHeadersPolicy(scope, id, {
    responseHeadersPolicyName: props.name,
    comment: props.comment,
    securityHeadersBehavior: {
      strictTransportSecurity: {
        accessControlMaxAge: cdk.Duration.days(365),
        includeSubdomains: true,
        preload: true,
        override: true,
      },
      contentTypeOptions: { override: true },
      ...(embeddable
        ? {}
        : {
            frameOptions: {
              frameOption: cloudfront.HeadersFrameOption.DENY,
              override: true,
            },
          }),
      referrerPolicy: {
        referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN,
        override: true,
      },
      contentSecurityPolicy: {
        contentSecurityPolicy,
        override: true,
      },
      xssProtection: {
        protection: true,
        modeBlock: true,
        override: true,
      },
    },
    customHeadersBehavior: {
      customHeaders: [
        {
          header: 'Permissions-Policy',
          value: 'camera=(), microphone=(), geolocation=(), payment=()',
          override: true,
        },
        {
          header: 'Cross-Origin-Opener-Policy',
          value: crossOriginOpenerPolicy,
          override: true,
        },
        {
          header: 'Cross-Origin-Resource-Policy',
          value: crossOriginResourcePolicy,
          override: true,
        },
      ],
    },
  });
}
