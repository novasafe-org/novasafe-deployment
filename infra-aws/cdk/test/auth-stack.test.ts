import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { AuthStack } from '../lib/platform/auth-stack';
import { getDomainsForEnvironment } from '../lib/shared/domains';
import {
  getEnvironment,
  toCdkEnvironment,
} from '../lib/shared/environments';

function findCertificateTemplate(app: cdk.App): Template {
  const assembly = app.synth();
  const certificateStack = assembly.stacks.find((stack) =>
    stack.stackName.includes('Certificate'),
  );

  if (!certificateStack) {
    throw new Error('Certificate stack not found in CDK assembly');
  }

  return Template.fromJSON(certificateStack.template);
}

describe('AuthStack', () => {
  it('provisions SSR Lambda hosting for start.novasafe.io', () => {
    const app = new cdk.App();
    const environment = getEnvironment('development');

    const stack = new AuthStack(app, 'test-auth', {
      environment,
      domains: getDomainsForEnvironment(environment),
      env: toCdkEnvironment(environment),
    });

    const template = Template.fromStack(stack);
    const certificateTemplate = findCertificateTemplate(app);

    template.resourceCountIs('AWS::ECR::Repository', 0);
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'novasafe-dev-fn-auth',
      Handler: 'dist/runtimes/lambda.handler',
    });
    template.resourceCountIs('AWS::S3::Bucket', 2);
    template.resourceCountIs('AWS::CloudFront::Distribution', 1);
    certificateTemplate.resourceCountIs('AWS::CertificateManager::Certificate', 1);

    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        Aliases: Match.arrayWith(['dev.start.novasafe.io']),
      }),
    });

    template.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
      ResponseHeadersPolicyConfig: Match.objectLike({
        SecurityHeadersConfig: Match.objectLike({
          ContentSecurityPolicy: Match.objectLike({
            ContentSecurityPolicy: Match.stringLikeRegexp('accounts\\.google\\.com'),
          }),
        }),
      }),
    });

    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        CacheBehaviors: Match.arrayWith([Match.objectLike({ PathPattern: '/login*' })]),
      }),
    });

    template.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
      ResponseHeadersPolicyConfig: Match.objectLike({
        Name: Match.stringLikeRegexp('auth-login-security-headers'),
        SecurityHeadersConfig: Match.objectLike({
          FrameOptions: Match.absent(),
          ContentSecurityPolicy: Match.objectLike({
            ContentSecurityPolicy: Match.stringLikeRegexp(
              'frame-ancestors https://dev\\.novasafe\\.io',
            ),
          }),
        }),
        CustomHeadersConfig: Match.objectLike({
          Items: Match.arrayWith([
            Match.objectLike({
              Header: 'Cross-Origin-Resource-Policy',
              Value: 'same-site',
            }),
          ]),
        }),
      }),
    });
  });

  it('imports existing content bucket in production', () => {
    const app = new cdk.App();
    const environment = getEnvironment('production');

    const stack = new AuthStack(app, 'test-auth-prod', {
      environment,
      domains: getDomainsForEnvironment(environment),
      env: toCdkEnvironment(environment),
    });

    const template = Template.fromStack(stack);

    // Content bucket is imported (RETAINed from static-site era); only cf-logs bucket is created.
    template.resourceCountIs('AWS::S3::Bucket', 1);
    template.resourceCountIs('AWS::S3::BucketPolicy', 2);
    template.hasOutput('AuthBucketName', {
      Value: `novasafe-prod-bucket-auth-${environment.awsAccount}`,
    });

    template.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
      ResponseHeadersPolicyConfig: Match.objectLike({
        Name: Match.stringLikeRegexp('auth-login-security-headers'),
        SecurityHeadersConfig: Match.objectLike({
          ContentSecurityPolicy: Match.objectLike({
            ContentSecurityPolicy: Match.stringLikeRegexp(
              'frame-ancestors https://novasafe\\.io https://www\\.novasafe\\.io',
            ),
          }),
        }),
      }),
    });
  });
});
