"""Policy gateway. Qualify against the catalog and bind each reference before rewriting.
Only masked sources are visible to user expressions. Post-fetch and aggregate inputs
receive private names only at checked use sites. Audit persistence precedes release.
"""

from .gateway import Gateway as build_gateway

__all__ = ["build_gateway"]
