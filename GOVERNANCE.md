# Governance

This page describes how HNBCRM is run today. It describes the present, including the parts that are weak. Anything that depends on legal advice still under way is marked **being defined**.

## Who decides

HNBCRM has one maintainer: the owner of this repository, [ericmil87](https://github.com/ericmil87). The maintainer has the final say on what is merged, what is released, the license, the trademark, the plans and prices of the hosted service, and how the built-in AI attendant behaves.

There is no committee, foundation, steering group or voting. Issues, pull requests and discussions inform a decision; they do not vote on it.

## Roles that exist today

| Role | Who | What they can do |
|---|---|---|
| Maintainer | one person | Reviews and merges, releases, publishes the `hnbcrm-mcp` npm package, administers the repository and operates the hosted service at hnbcrm.com |
| Contributor | anyone whose issue, review or pull request helped | Propose, discuss, send changes (see [CONTRIBUTING.md](CONTRIBUTING.md)) |

No reviewer, area-maintainer or moderator role exists yet. If the maintainer gives someone review or merge rights, that will be announced in this file, with the person's agreement.

## How decisions are made

- **Day-to-day changes** (bug fixes, docs, translations, features): decided in the pull request or issue, by the maintainer. A "no" comes with the reason.
- **Changes that affect what you can rely on** (the license, the list in "What stays free" below, the trademark policy, the AI contribution policy, plans and prices of the hosted service, and how the AI attendant behaves toward customers): see "How changes are announced".

Releases are recorded in [CHANGELOG.md](CHANGELOG.md), which is written in Portuguese.

## License and what stays free

The code in this repository is under the [MIT License](LICENSE), and so is the `hnbcrm-mcp` package ([mcp-server/LICENSE](mcp-server/LICENSE)). This is the project's commitment, on top of the license text:

1. **What has been released under MIT stays MIT.** A released version cannot be un-licensed. If the license of future versions ever changes, the last commit under MIT will be tagged.
2. **These stay in the MIT-licensed code**, and we will not move them out of it or put them behind a license check:
   - the core CRM: contacts, leads, pipeline, conversations, handoffs, tasks and team permissions;
   - the export of an organization's data (CSV per entity and a versioned JSON backup of the organization);
   - the REST API and the MCP server for your own organization;
   - self-hosting with no activation key, no remote license check and no required telemetry;
   - the AI attendant running on your own LLM provider key.
3. **What is paid is the service, not the code:** the hosted version at hnbcrm.com, its operation and support, and deployment work done for a customer. On the hosted service, plans limit features and usage; those limits apply to organizations on a plan or on a trial. A self-hosted deployment creates organizations with no plan limits unless its operator sets `BILLING_TRIAL_ON_SIGNUP`.
4. **Contributions come in under the same license as the repository** (MIT in, MIT out), certified per commit with the Developer Certificate of Origin. There is no contributor license agreement. See [CONTRIBUTING.md](CONTRIBUTING.md).
5. **Your contribution and the paid service.** Code you contribute is MIT and also runs in the paid hosted service. Which hosted plan includes a feature is the maintainer's decision; contributing code does not decide it and does not create a commercial relationship. If the maintainer expects a change to affect what is paid on the hosted service, they say so before merging.

Two notes so that item 2 is not read as more than it says:

- Some optional modules are switched on per organization. One of them, the Products and services catalog, also depends on a platform-level release setting. That setting is plain data in your own deployment, not a license key: a self-hoster changes it with `npx convex run opsCatalog:internalSetCatalogReleaseMode` (see [docs/architecture/catalog.md](docs/architecture/catalog.md)). On the hosted service, the policy is that the catalog is available from the lowest-priced plan; the maintainer releases it from the admin panel, so it may not be switched on for every account yet.
- Product analytics on the web app are off unless the operator sets `VITE_POSTHOG_KEY` at build time.

There is no tested self-hosting guide yet; the README says the same.

### Being defined

A legal review is still under way. Until it is done, this file makes no statement about:

- who the formal copyright holder is. The two license files currently name "HNBCRM contributors" and "HNBCRM Team";
- who holds the HNBCRM name and logo, and whether they are or will be registered as a trademark (see [TRADEMARK.md](TRADEMARK.md));
- whether the wording of the sign-off or of the commitment above needs to change.

When these are settled, this section will be replaced by what was decided.

## How changes are announced

- **License, or anything in the "What stays free" list:** announced in this repository at least 30 days before it takes effect, with the reason, so people can respond. Never retroactive: it would apply only to versions released after it.
- **Plans, prices and limits of the hosted service; how the AI attendant behaves toward customers; the trademark and AI policies:** announced before they take effect, never retroactive.
- **Where:** [CHANGELOG.md](CHANGELOG.md) and, for anything in this file, a pull request that changes this file.

## Where the community talks

- **This repository:** issues and pull requests, plus the Discussions tab if it is enabled.
- **A WhatsApp group**, in Portuguese. Its invite link is not published in this repository.

Written artifacts (this file, the README, API docs) are in English; conversation in Portuguese is welcome everywhere.

The maintainer spends about five hours a week on the community. The response time this allows is in [CONTRIBUTING.md](CONTRIBUTING.md) and nowhere else.

Paying customers of the hosted service are supported through a separate channel (support tickets inside the app). Community spaces are not customer support, and the community's response time does not apply to it.

No real customer, screenshot or case appears in an issue, pull request or discussion without written authorization from whoever operates that account. Examples are fictional. See [CONTRIBUTING.md](CONTRIBUTING.md).

Conduct in all of these spaces follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Single point of failure

The bus factor of this project is one. A single person is the only administrator of this repository, the only publisher of the npm package, and the only person with access to the domain and to the deployments of the hosted service.

What this means in practice:

- If the maintainer is unavailable, nothing is reviewed, merged or released, and nobody else can operate the hosted service.
- What does not depend on the maintainer: the code is MIT and can be forked, and an organization's data can be exported from inside the app.

The goal is a second person with emergency access to the repository, the npm package, the domain and the hosted service. That person does not exist yet, and there is no date. When there is one, this section will name the role and what it can do.

## Changing this document

By pull request to this file. The maintainer decides; the change and its reason stay in the history.
