// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @dev Test-only faucet token that mirrors tUSD8's six decimal places.
contract MockUSD8 is ERC20 {
    bool public failTransfers;
    address public callbackTarget;
    uint256 public callbackInvoice;
    bool public callbackSucceeded;

    constructor() ERC20("Mock USD8", "mtUSD8") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    /// @dev Test controls for transfer rollback and reentrancy coverage.
    function setTransferFailure(bool fail) external {
        failTransfers = fail;
    }

    function setCallback(address target, uint256 invoiceId) external {
        callbackTarget = target;
        callbackInvoice = invoiceId;
    }

    function _update(
        address from,
        address to,
        uint256 amount
    ) internal override {
        if (from != address(0) && to != address(0)) {
            require(!failTransfers, "MockUSD8: transfer failed");
            if (from == callbackTarget) {
                (callbackSucceeded, ) = callbackTarget.call(
                    abi.encodeWithSignature(
                        "payInvoice(uint256)",
                        callbackInvoice
                    )
                );
            }
        }
        super._update(from, to, amount);
    }
}
